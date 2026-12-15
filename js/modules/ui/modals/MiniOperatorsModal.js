/**
 * 👥 MiniOperatorsModal.js
 *
 * Modal para gestionar encargados de Mini (`asistencia.mini_operators`) en la obra activa:
 * - Generar/copiar enlace o código de invitación para Mini (`acceso-api`, `destino = 'mini'`).
 * - Aprobar o rechazar solicitudes pendientes de encargados con cuenta Google.
 * - Listar, revocar y reactivar encargados activos (`sa-api`).
 * - Alta manual por Firebase UID (en bloque colapsable avanzado).
 */

import { Modal } from '../../components/Modal.js';
import { html, safeJoin } from '../../utils/SafeHtml.js';
import { APP_CONFIG } from '../../config/Config.js';
import { saApiClient, accesoApiClient } from '../../services/SaApiClient.js';

function readStoredBinding(origenSaId) {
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

function buildMiniInviteUrl(code, baseUrl = APP_CONFIG.MINI_APP_URL) {
    const cleanBase = String(baseUrl || 'https://miniasist.erlin.do').replace(/\/+$/, '');
    return `${cleanBase}/?miniInvite=${encodeURIComponent(String(code || '').trim())}`;
}

function formatDateShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    try {
        return d.toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' });
    } catch {
        return d.toISOString().slice(0, 16).replace('T', ' ');
    }
}

export class MiniOperatorsModal {
    constructor({
        saProjectId,
        currentUserUid = null,
        currentUserName = null,
        client = saApiClient,
        accessClient = accesoApiClient,
        miniAppUrl = APP_CONFIG.MINI_APP_URL,
        notify = null
    } = {}) {
        const rawId = saProjectId ? String(saProjectId).trim() : '';
        const binding = readStoredBinding(rawId);
        this.origenSaId = rawId;
        this.saProjectId = binding?.targetProjectId || rawId;
        this.projectDisplayName = binding?.nombre || this.saProjectId;

        this.currentUserUid = currentUserUid ? String(currentUserUid).trim() : null;
        this.currentUserName = currentUserName ? String(currentUserName).trim() : null;
        this.client = client;
        this.accessClient = accessClient;
        this.miniAppUrl = miniAppUrl;
        this.notify = notify;

        this.operators = [];
        this.inviteLink = null; // { id, expira_en }
        this.pendingRequests = [];
        this.canManageInvites = true;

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
            subtitle: this.projectDisplayName ? `Obra: ${this.projectDisplayName}` : 'Sin obra activa',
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

    _renderInviteSection(disabled) {
        if (!this.saProjectId || !this.canManageInvites || typeof this.accessClient?.manageLink !== 'function') {
            return '';
        }
        const inviteUrl = this.inviteLink?.id ? buildMiniInviteUrl(this.inviteLink.id, this.miniAppUrl) : '';

        return html`
            <div style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.3);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div>
                        <div style="font-size:0.76rem;text-transform:uppercase;letter-spacing:0.04em;color:#38bdf8;">Invitar encargado por enlace (sin UID)</div>
                        <div style="font-size:0.82rem;color:#cbd5e1;margin-top:2px;">
                            Comparte este enlace por WhatsApp; el encargado abre Mini con Google y tú apruebas su solicitud aquí abajo.
                        </div>
                    </div>
                    ${!this.inviteLink ? html`
                        <button type="button" class="btn-primary" data-mini-invite-generate ${disabled ? 'disabled' : ''}
                                style="padding:7px 12px;border-radius:8px;font-size:0.82rem;white-space:nowrap;">
                            Generar enlace
                        </button>
                    ` : ''}
                </div>

                ${this.inviteLink ? html`
                    <div style="display:flex;flex-direction:column;gap:6px;">
                        <input type="text" readonly value="${inviteUrl}" data-mini-invite-url
                               style="width:100%;padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#020617;color:#e2e8f0;font-size:0.8rem;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                            <small style="color:#94a3b8;">
                                Código: <code>${this.inviteLink.id}</code>${this.inviteLink.expira_en ? ` · Vence ${formatDateShort(this.inviteLink.expira_en)}` : ''}
                            </small>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button type="button" class="btn-primary" data-mini-invite-copy ${disabled ? 'disabled' : ''}
                                        style="padding:5px 10px;border-radius:6px;font-size:0.78rem;">
                                    Copiar enlace
                                </button>
                                <button type="button" class="btn-secondary" data-mini-invite-generate ${disabled ? 'disabled' : ''}
                                        style="padding:5px 10px;border-radius:6px;font-size:0.78rem;">
                                    Regenerar
                                </button>
                                <button type="button" class="btn-secondary" data-mini-invite-disable ${disabled ? 'disabled' : ''}
                                        style="padding:5px 10px;border-radius:6px;font-size:0.78rem;">
                                    Desactivar
                                </button>
                            </div>
                        </div>
                    </div>
                ` : ''}
            </div>
        `;
    }

    _renderPendingRequests(disabled) {
        if (!this.pendingRequests.length) return '';
        const items = this.pendingRequests.map(req => html`
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 10px;border-top:1px solid #1e293b;flex-wrap:wrap;">
                <div>
                    <div style="font-weight:600;color:#f8fafc;font-size:0.86rem;">${req.nombre || req.correo}</div>
                    <div style="font-size:0.78rem;color:#94a3b8;">
                        ${req.correo}${req.solicitada_en ? ` · ${formatDateShort(req.solicitada_en)}` : ''}
                    </div>
                </div>
                <div style="display:flex;gap:6px;">
                    <button type="button" class="btn-primary" data-mini-req-approve="${req.id}" ${disabled ? 'disabled' : ''}
                            style="padding:5px 10px;border-radius:6px;font-size:0.78rem;">
                        Aprobar
                    </button>
                    <button type="button" class="btn-secondary" data-mini-req-reject="${req.id}" ${disabled ? 'disabled' : ''}
                            style="padding:5px 10px;border-radius:6px;font-size:0.78rem;">
                        Rechazar
                    </button>
                </div>
            </div>
        `);

        return html`
            <div style="border:1px solid rgba(251,191,36,0.35);border-radius:10px;background:rgba(251,191,36,0.06);overflow:hidden;">
                <div style="padding:8px 10px;font-size:0.78rem;font-weight:600;color:#fbbf24;text-transform:uppercase;letter-spacing:0.04em;">
                    ⏳ Solicitudes pendientes de Mini (${this.pendingRequests.length})
                </div>
                ${safeJoin(items)}
            </div>
        `;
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
                    Los encargados autorizados aquí pueden descargar el personal de esta obra y enviar asistencias desde <strong>Mini</strong> con su cuenta de Google.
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

                ${this._renderInviteSection(disabled)}
                ${this._renderPendingRequests(disabled)}

                <div style="max-height:240px;overflow:auto;border:1px solid #1e293b;border-radius:8px;">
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

                <details style="font-size:0.82rem;color:#94a3b8;">
                    <summary style="cursor:pointer;user-select:none;">Alta manual por Firebase UID (avanzado)</summary>
                    <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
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
                    </div>
                </details>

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

        root.querySelector('[data-mini-invite-generate]')?.addEventListener('click', () => {
            this.handleManageInvite('generar');
        });
        root.querySelector('[data-mini-invite-disable]')?.addEventListener('click', () => {
            this.handleManageInvite('desactivar');
        });
        root.querySelector('[data-mini-invite-copy]')?.addEventListener('click', () => {
            this.handleCopyInvite();
        });
        root.querySelectorAll('[data-mini-req-approve]').forEach(btn => {
            btn.addEventListener('click', () => {
                this.handleResolveRequest(btn.getAttribute('data-mini-req-approve'), 'aprobada');
            });
        });
        root.querySelectorAll('[data-mini-req-reject]').forEach(btn => {
            btn.addEventListener('click', () => {
                this.handleResolveRequest(btn.getAttribute('data-mini-req-reject'), 'rechazada');
            });
        });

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
            const opsPromise = this.client.listMiniOperators({ saProjectId: this.saProjectId });
            const inboxPromise = typeof this.accessClient?.getInbox === 'function'
                ? this.accessClient.getInbox({ saProjectId: this.saProjectId }).catch((err) => {
                    if (err?.status === 403 || err?.code === 'NO_AUTORIZADO') {
                        this.canManageInvites = false;
                    }
                    return null;
                })
                : Promise.resolve(null);

            const [list, inbox] = await Promise.all([opsPromise, inboxPromise]);
            this.operators = Array.isArray(list) ? list : [];
            if (inbox && typeof inbox === 'object') {
                this.canManageInvites = true;
                this.inviteLink = inbox.enlaces?.mini || null;
                this.pendingRequests = Array.isArray(inbox.solicitudes)
                    ? inbox.solicitudes.filter(s => s.destino === 'mini' && s.estado === 'pendiente')
                    : [];
            }
        } catch (error) {
            this.errorMessage = error?.message || 'No se pudo cargar la lista de encargados de Mini.';
        } finally {
            this.loading = false;
            this._renderBody();
        }
    }

    async handleManageInvite(operacion) {
        if (!this.saProjectId || this.saving || typeof this.accessClient?.manageLink !== 'function') return;
        this.saving = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            const link = await this.accessClient.manageLink({
                saProjectId: this.saProjectId,
                destino: 'mini',
                operacion
            });
            this.inviteLink = operacion === 'desactivar' ? null : (link || null);
            if (typeof this.notify === 'function') {
                this.notify(
                    operacion === 'desactivar'
                        ? 'Enlace de invitación desactivado.'
                        : 'Enlace de invitación de Mini generado.',
                    'success'
                );
            }
        } catch (error) {
            this.errorMessage = error?.message || 'No se pudo actualizar el enlace de invitación.';
        } finally {
            this.saving = false;
            this._renderBody();
        }
    }

    async handleCopyInvite() {
        if (!this.inviteLink?.id) return;
        const url = buildMiniInviteUrl(this.inviteLink.id, this.miniAppUrl);
        try {
            if (navigator?.clipboard?.writeText) {
                await navigator.clipboard.writeText(url);
            }
            if (typeof this.notify === 'function') {
                this.notify('Enlace de invitación copiado al portapapeles.', 'success');
            }
        } catch {
            this.errorMessage = 'No se pudo copiar automáticamente. Selecciona y copia el enlace del campo.';
            this._renderBody();
        }
    }

    async handleResolveRequest(requestId, decision) {
        if (!this.saProjectId || !requestId || this.saving || typeof this.accessClient?.resolveRequest !== 'function') return;
        this.saving = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            await this.accessClient.resolveRequest({
                saProjectId: this.saProjectId,
                id: requestId,
                decision
            });
            if (typeof this.notify === 'function') {
                this.notify(
                    decision === 'aprobada'
                        ? 'Solicitud aprobada: encargado dado de alta en Mini.'
                        : 'Solicitud rechazada.',
                    'success'
                );
            }
            this.saving = false;
            await this.loadOperators();
        } catch (error) {
            this.saving = false;
            this.errorMessage = error?.message || 'No se pudo resolver la solicitud.';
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
