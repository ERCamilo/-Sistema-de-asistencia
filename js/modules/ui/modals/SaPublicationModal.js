/**
 * ☁️ SaPublicationModal.js
 *
 * Modal amigable para conectar la obra activa de SA con Supabase y publicar respaldos:
 * - Consulta `sa_me` para mostrar obras por nombre, empresa y rol (sin exigir códigos PRJ-...).
 * - Si la obra local aún no está vinculada, permite:
 *   1) Comparar y enviar el personal para aprobación en Revisiones.
 *   2) Publicar como obra nueva en Supabase (`register_project` + respaldo).
 * - Si ya está vinculada, publica en 1 clic el bloque operativo (`sa-publicacion-api`)
 *   y, opcionalmente para admin, el espejo financiero privado (`sa-api -> publish_finances`).
 */

import { Modal } from '../../components/Modal.js';
import { html } from '../../utils/SafeHtml.js';
import {
    buildSaPublicationPayload,
    buildSaFinancesPayload,
    saPublicationClient
} from '../../services/SaPublicationService.js';
import { reviewLink } from '../../services/SaLinkReview.js';
import { saApiClient, accesoApiClient, revisionApiClient } from '../../services/SaApiClient.js';

const BINDING_STORAGE_PREFIX = 'sa_supabase_binding_v1:';
const UUID_V4_RE = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

export function extractRevisionesInviteCode(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    const match = UUID_V4_RE.exec(text);
    return match ? match[0].toLowerCase() : '';
}

function readStoredBinding(origenSaId) {
    if (!origenSaId || typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(`${BINDING_STORAGE_PREFIX}${origenSaId}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed.targetProjectId === 'string' && parsed.targetProjectId.trim()
            ? parsed
            : null;
    } catch {
        return null;
    }
}

function saveStoredBinding(origenSaId, binding) {
    if (!origenSaId || typeof localStorage === 'undefined') return;
    try {
        if (!binding?.targetProjectId) {
            localStorage.removeItem(`${BINDING_STORAGE_PREFIX}${origenSaId}`);
            return;
        }
        localStorage.setItem(`${BINDING_STORAGE_PREFIX}${origenSaId}`, JSON.stringify({
            targetProjectId: binding.targetProjectId,
            nombre: binding.nombre || null,
            empresa: binding.empresa || null,
            rol: binding.rol || null,
            updatedAt: new Date().toISOString()
        }));
    } catch {
        // Ignorar errores de cuota/modo privado en localStorage.
    }
}

function formatSyncDate(iso) {
    if (!iso) return 'Sin sincronización previa';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Sin sincronización previa';
    try {
        return d.toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' });
    } catch {
        return d.toISOString().slice(0, 16).replace('T', ' ');
    }
}

function roleLabel(rol) {
    if (rol === 'admin') return 'Administrador';
    if (rol === 'revisor') return 'Revisor';
    return rol || 'Acceso';
}

function generateNewProjectId() {
    const stamp = Date.now().toString(36);
    const rand = Math.random().toString(36).slice(2, 6);
    return `PRJ-${stamp}-${rand}`;
}

export class SaPublicationModal {
    constructor({
        saProjectId,
        projectName = '',
        employees = [],
        positions = [],
        settings = {},
        dayHoursConfig = {},
        payrollClosures = [],
        scope = null,
        client = saPublicationClient,
        financesClient = saApiClient,
        accessClient = accesoApiClient,
        revisionClient = revisionApiClient,
        readCurrent = null,
        notify = null
    } = {}) {
        this.origenSaId = saProjectId ? String(saProjectId).trim() : '';
        this.origenNombre = String(projectName || settings?.companyName || '').trim();
        this.newProjectName = this.origenNombre || 'Mi obra';
        this.newProjectId = '';

        const stored = readStoredBinding(this.origenSaId);
        this.targetProjectId = stored?.targetProjectId || this.origenSaId;

        this.employees = employees;
        this.positions = positions;
        this.settings = settings;
        this.dayHoursConfig = dayHoursConfig;
        this.payrollClosures = payrollClosures;
        this.scope = scope;
        this.client = client;
        this.financesClient = financesClient;
        this.accessClient = accessClient;
        this.notify = notify;

        this.includePersonal = true;
        this.includeCalendar = true;
        this.includeClosures = true;
        this.includeSalaries = true;
        this.includeLoans = true;
        this.revisionClient = revisionClient;
        this.readCurrent = readCurrent;
        this.review = null;
        this.closed = false;

        this.accountInfo = null;
        this.projects = [];
        this.linkedProject = null;
        this.changingBinding = false;
        this.mode = 'link'; // 'link' | 'create'
        this.loadingAccount = false;
        this.accountError = '';
        this.previewError = '';

        this.inviteCodeDraft = '';
        this.inviteStatus = '';
        this.scanningQr = false;
        this._scanStream = null;
        this._scanTimer = null;

        this.publishing = false;
        this.errorMessage = '';
        this.result = null;
        this.financesResult = null;
        this.pendingLinkResult = null;
        this.modal = null;
    }

    open() {
        this.modal = new Modal({
            title: 'Conexión y respaldo en Supabase',
            subtitle: this.origenNombre
                ? `Obra local: ${this.origenNombre}`
                : (this.origenSaId ? `Obra local: ${this.origenSaId}` : 'Sin obra activa'),
            size: 'medium',
            onClose: () => { this.closed = true; this.review = null; },
            content: this._buildMarkup()
        });
        this.modal.open();
        this._bindEvents();
        if (typeof this.financesClient?.me === 'function') {
            this.loadAccountContext();
        }
        return this;
    }

    close() {
        this._stopQrScanner();
        this.modal?.close();
    }

    async loadAccountContext() {
        if (typeof this.financesClient?.me !== 'function') return null;
        this.review = null;
        this.loadingAccount = true;
        this.accountError = '';
        this._renderBody();

        try {
            const data = await this.financesClient.me();
            this.accountInfo = data || null;
            this.projects = Array.isArray(data?.proyectos) ? data.proyectos : [];

            const matched = this.projects.find(p =>
                p.sa_project_id === this.origenSaId
                || (Array.isArray(p.origenes) && p.origenes.includes(this.origenSaId))
            ) || null;

            if (matched) {
                this.linkedProject = matched;
                this.targetProjectId = matched.sa_project_id;
                this.changingBinding = false;
                saveStoredBinding(this.origenSaId, {
                    targetProjectId: matched.sa_project_id,
                    nombre: matched.nombre,
                    empresa: matched.empresa,
                    rol: matched.rol
                });
                if (matched.rol !== 'admin') {
                    this.includeSalaries = false;
                    this.includeLoans = false;
                }
            } else {
                this.linkedProject = null;
                if (this.projects.length > 0) {
                    const stored = readStoredBinding(this.origenSaId);
                    const storedExists = stored && this.projects.some(p => p.sa_project_id === stored.targetProjectId);
                    this.targetProjectId = storedExists ? stored.targetProjectId : this.projects[0].sa_project_id;
                    this.mode = 'link';
                } else {
                    this.targetProjectId = this.origenSaId;
                    this.mode = 'create';
                }
            }
            return data;
        } catch (error) {
            this.accountError = error?.message || 'No se pudo consultar tus obras en Supabase.';
            return null;
        } finally {
            this.loadingAccount = false;
            this._renderBody();
        }
    }

    _isLinkedView() {
        return Boolean(this.linkedProject && !this.changingBinding);
    }

    _isLinkFlow() {
        return !this._isLinkedView() && Boolean(this.accountInfo) && this.mode === 'link';
    }

    _isCreateFlow() {
        return !this._isLinkedView() && Boolean(this.accountInfo) && this.mode === 'create';
    }

    _origenAlreadyInSupabase() {
        if (!this.origenSaId) return false;
        return this.projects.some(p =>
            p.sa_project_id === this.origenSaId
            || (Array.isArray(p.origenes) && p.origenes.includes(this.origenSaId))
        );
    }

    _getCreateProjectId() {
        if (this.origenSaId && !this._origenAlreadyInSupabase()) {
            return this.origenSaId;
        }
        if (!this.newProjectId) {
            this.newProjectId = generateNewProjectId();
        }
        return this.newProjectId;
    }

    _selectedProject() {
        if (this._isLinkedView()) return this.linkedProject;
        return this.projects.find(p => p.sa_project_id === this.targetProjectId) || null;
    }

    _canPublishFinances() {
        if (!this.accountInfo) return true; // Modo fallback sin sa_me (o mocks unitarios)
        if (this._isCreateFlow()) {
            return this.accountInfo?.owner?.estado === 'aprobado';
        }
        const selected = this._selectedProject();
        return !selected || selected.rol === 'admin';
    }

    _effectiveTargetId() {
        if (this._isCreateFlow()) {
            return this._getCreateProjectId();
        }
        return this.targetProjectId;
    }

    _effectiveOrigenId(targetId) {
        if (this._isCreateFlow() && (!this.origenSaId || this._origenAlreadyInSupabase())) {
            return targetId;
        }
        return this.origenSaId || targetId;
    }

    _previewOperational(personalOnly = this._isLinkFlow()) {
        this.previewError = '';
        const target = this._effectiveTargetId();
        if (!target) return null;
        if (!personalOnly && !this.includePersonal && !this.includeCalendar && !this.includeClosures) return null;
        try {
            return buildSaPublicationPayload({
                saProjectId: target,
                origenSaId: this._effectiveOrigenId(target),
                employees: this.employees,
                positions: this.positions,
                settings: this.settings,
                dayHoursConfig: this.dayHoursConfig,
                payrollClosures: this.payrollClosures,
                scope: this.scope,
                includePersonal: personalOnly || this.includePersonal,
                includeCalendar: !personalOnly && this.includeCalendar,
                includeClosures: !personalOnly && this.includeClosures
            });
        } catch (error) {
            this.previewError = error?.message || 'No se pudo preparar el respaldo operativo.';
            return null;
        }
    }

    _previewFinances() {
        const target = this._effectiveTargetId();
        if (!target || !this._canPublishFinances()) return null;
        if (!this.includeSalaries && !this.includeLoans) return null;
        try {
            return buildSaFinancesPayload({
                saProjectId: target,
                origenSaId: this._effectiveOrigenId(target),
                employees: this.employees,
                positions: this.positions,
                settings: this.settings,
                scope: this.scope,
                includeSalaries: this.includeSalaries,
                includeLoans: this.includeLoans
            });
        } catch (error) {
            if (!this.previewError) {
                this.previewError = error?.message || 'No se pudo preparar el respaldo financiero.';
            }
            return null;
        }
    }

    _renderBody() {
        const body = this.modal?.element?.querySelector('.modal-body');
        if (!body) return;
        body.innerHTML = String(this._buildMarkup());
        this._bindEvents();
    }

    _renderLinkedCard() {
        const p = this.linkedProject;
        const label = p.nombre || 'Obra sin nombre';
        const company = p.empresa || p.owner_nombre || 'Sin empresa registrada';
        const empCount = p.conteos?.empleados ?? 0;
        const cardCount = p.conteos?.tarjetas ?? 0;

        return html`
            <div style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.35);">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                    <div>
                        <div style="font-size:0.74rem;text-transform:uppercase;letter-spacing:0.04em;color:#38bdf8;">Obra vinculada en Supabase</div>
                        <div style="font-size:0.98rem;font-weight:600;color:#f8fafc;margin-top:2px;">${label}</div>
                        <div style="font-size:0.8rem;color:#94a3b8;margin-top:2px;">
                            ${company} · <strong>${roleLabel(p.rol)}</strong>
                        </div>
                    </div>
                    <button type="button" class="btn-secondary" data-pub-change-binding ${this.publishing ? 'disabled' : ''}
                            style="padding:5px 10px;font-size:0.76rem;border-radius:6px;">
                        Cambiar obra
                    </button>
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:0.78rem;color:#cbd5e1;">
                    <span>👥 ${empCount} empleados</span>
                    <span>🪪 ${cardCount} tarjetas</span>
                    <span>🕒 ${formatSyncDate(p.ultima_sync)}</span>
                </div>
                <button type="button" class="btn-secondary" data-compare-linked ${this.publishing ? 'disabled' : ''}>Comparar personal sin publicar</button>
                ${this.review ? this._renderReview(this.review.count) : ''}
                ${p.vinculaciones_pendientes > 0 ? html`
                    <div style="font-size:0.78rem;color:#fbbf24;">
                        ⏳ Hay ${p.vinculaciones_pendientes} solicitud(es) de vinculación pendiente(s) en Revisiones.
                    </div>
                ` : ''}
            </div>
        `;
    }

    _renderUnlinkedSelector() {
        const isApprovedOwner = this.accountInfo?.owner?.estado === 'aprobado';
        const hasProjects = this.projects.length > 0;
        const alreadyLinkedElsewhere = this._origenAlreadyInSupabase();

        return html`
            <div style="display:flex;flex-direction:column;gap:10px;">
                ${this.changingBinding && this.linkedProject ? html`
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.78rem;color:#94a3b8;">
                        <span>Vinculada actualmente a: <strong style="color:#e2e8f0;">${this.linkedProject.nombre || this.linkedProject.sa_project_id}</strong></span>
                        <button type="button" class="btn-secondary" data-pub-cancel-binding ${this.publishing ? 'disabled' : ''}
                                style="padding:4px 9px;font-size:0.74rem;border-radius:6px;">
                            ← Volver
                        </button>
                    </div>
                ` : ''}
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                    <button type="button" data-pub-mode="link" ${this.publishing ? 'disabled' : ''}
                            style="padding:9px 10px;border-radius:8px;text-align:left;cursor:pointer;border:1px solid ${this.mode === 'link' ? '#38bdf8' : '#334155'};background:${this.mode === 'link' ? 'rgba(56,189,248,0.14)' : '#0f172a'};color:#f8fafc;">
                        <div style="font-size:0.84rem;font-weight:600;">🔗 Vincular a obra existente</div>
                        <div style="font-size:0.74rem;color:#94a3b8;margin-top:2px;">Conecta con una obra ya activa sin perder datos</div>
                    </button>
                    <button type="button" data-pub-mode="create" ${this.publishing ? 'disabled' : ''}
                            style="padding:9px 10px;border-radius:8px;text-align:left;cursor:pointer;border:1px solid ${this.mode === 'create' ? '#38bdf8' : '#334155'};background:${this.mode === 'create' ? 'rgba(56,189,248,0.14)' : '#0f172a'};color:#f8fafc;">
                        <div style="font-size:0.84rem;font-weight:600;">✨ Publicar como obra nueva</div>
                        <div style="font-size:0.74rem;color:#94a3b8;margin-top:2px;">Sube esta obra de SA como nueva en Supabase</div>
                    </button>
                </div>

                ${this.mode === 'link' ? html`
                    <div style="display:flex;flex-direction:column;gap:8px;">
                        ${hasProjects ? html`
                            <div style="font-size:0.8rem;color:#cbd5e1;">Elige la obra en Supabase a la que deseas vincular:</div>
                            <div style="display:flex;flex-direction:column;gap:6px;max-height:190px;overflow-y:auto;">
                                ${this.projects.map(p => {
                                    const selected = p.sa_project_id === this.targetProjectId;
                                    return html`
                                        <label style="display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border-radius:8px;cursor:pointer;border:1px solid ${selected ? '#38bdf8' : '#1e293b'};background:${selected ? 'rgba(56,189,248,0.10)' : '#0f172a'};">
                                            <input type="radio" name="sa-pub-project" value="${p.sa_project_id}" data-pub-pick-project
                                                   ${selected ? 'checked' : ''} ${this.publishing ? 'disabled' : ''} style="margin-top:3px;">
                                            <span style="display:flex;flex-direction:column;gap:2px;flex:1;">
                                                <span style="font-size:0.88rem;font-weight:600;color:#f8fafc;">${p.nombre || p.sa_project_id}</span>
                                                <span style="font-size:0.76rem;color:#94a3b8;">
                                                    ${p.empresa || p.owner_nombre || 'Sin empresa'} · ${roleLabel(p.rol)} · ${p.conteos?.empleados ?? 0} emp. · ${formatSyncDate(p.ultima_sync)}
                                                </span>
                                            </span>
                                        </label>
                                    `;
                                })}
                            </div>
                        ` : html`
                            <div style="padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #334155;font-size:0.82rem;color:#cbd5e1;line-height:1.45;">
                                Tu cuenta todavía no aparece como <strong>Administrador</strong> ni <strong>Revisor</strong> en ninguna obra existente en Supabase.
                                Escanea el código QR de invitación desde <strong>Revisiones</strong> o crea una obra nueva.
                            </div>
                        `}
                        <details ${!hasProjects || this.scanningQr || this.inviteStatus ? 'open' : ''} style="padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #334155;">
                            <summary style="cursor:pointer;font-size:0.82rem;font-weight:600;color:#38bdf8;">📷 Escanear QR o pegar invitación de Revisiones</summary>
                            <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                    <button type="button" class="btn-primary" data-pub-qr-scan ${this.publishing || this.scanningQr ? 'disabled' : ''}
                                            style="padding:7px 12px;border-radius:8px;font-size:0.8rem;">
                                        📷 Escanear QR
                                    </button>
                                    ${this.scanningQr ? html`
                                        <button type="button" class="btn-secondary" data-pub-qr-stop
                                                style="padding:7px 12px;border-radius:8px;font-size:0.8rem;">
                                            Cerrar cámara
                                        </button>
                                    ` : ''}
                                </div>
                                <video data-pub-qr-video autoplay playsinline muted
                                       style="${this.scanningQr ? 'display:block;' : 'display:none;'}width:100%;max-height:220px;border-radius:8px;background:#000;object-fit:cover;"></video>
                                <div style="display:flex;gap:6px;">
                                    <input type="text" data-pub-invite-input value="${this.inviteCodeDraft}" placeholder="Pega el enlace o código de Revisiones"
                                           ${this.publishing ? 'disabled' : ''}
                                           style="flex:1;padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#020617;color:#f8fafc;font-size:0.8rem;">
                                    <button type="button" class="btn-secondary" data-pub-invite-send ${this.publishing ? 'disabled' : ''}
                                            style="padding:7px 12px;border-radius:8px;font-size:0.8rem;white-space:nowrap;">
                                        Solicitar acceso
                                    </button>
                                </div>
                                ${this.inviteStatus ? html`
                                    <p role="status" style="margin:0;font-size:0.78rem;color:#fde68a;">${this.inviteStatus}</p>
                                ` : ''}
                            </div>
                        </details>
                        <div style="padding:8px 10px;border-radius:8px;background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.25);font-size:0.78rem;color:#bbf7d0;line-height:1.45;">
                            🛡️ <strong>Sin pérdida de datos:</strong> si hay diferencias o posibles empleados duplicados, no se toca la obra activa; tu respaldo queda guardado en <strong>Revisiones</strong> para confirmar la asociación y conservar las tarjetas NFC.
                        </div>
                    </div>
                ` : html`
                    <div style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                        <label style="display:flex;flex-direction:column;gap:4px;font-size:0.82rem;color:#cbd5e1;">
                            <span>Nombre visible de la nueva obra</span>
                            <input type="text" data-pub-new-name value="${this.newProjectName}" placeholder="Ej. Torre Norte"
                                   ${this.publishing ? 'disabled' : ''}
                                   style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#020617;color:#f8fafc;">
                        </label>
                        ${!isApprovedOwner && this.accountInfo ? html`
                            <div style="font-size:0.78rem;color:#fbbf24;">
                                Tu cuenta aún no figura como propietario aprobado para crear obras nuevas. Si eres revisor, usa la pestaña <strong>Vincular a obra existente</strong>.
                            </div>
                        ` : html`
                            <small style="color:#94a3b8;">
                                ${alreadyLinkedElsewhere
                                    ? 'Esta obra local ya está vinculada en Supabase; se creará una obra nueva independiente sin afectar la actual.'
                                    : 'Se creará la obra en tu cuenta de Supabase y se subirá el respaldo seleccionado.'}
                            </small>
                        `}
                    </div>
                `}

                <details style="font-size:0.78rem;color:#94a3b8;">
                    <summary style="cursor:pointer;user-select:none;">Opciones avanzadas</summary>
                    <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:10px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                        <label style="display:flex;flex-direction:column;gap:4px;">
                            <span>Código técnico de obra destino (solo si necesitas especificarlo manualmente)</span>
                            <input type="text" data-pub-target value="${this.targetProjectId}" placeholder="Ej. PRJ-mtrwcg20-24o3"
                                   ${this.publishing ? 'disabled' : ''}
                                   style="padding:6px 9px;border-radius:6px;border:1px solid #334155;background:#020617;color:#f8fafc;">
                        </label>
                    </div>
                </details>
            </div>
        `;
    }

    _renderPendingLinkResult() {
        const res = this.pendingLinkResult;
        if (!res) return '';
        const diff = res.diff || {};
        const dupCount = Array.isArray(diff.posiblesDuplicados) ? diff.posiblesDuplicados.length : 0;
        const newCount = Array.isArray(diff.nuevosEnSa) ? diff.nuevosEnSa.length : 0;
        const onlySupaCount = Array.isArray(diff.soloEnSupabase) ? diff.soloEnSupabase.length : 0;
        const changedCount = Array.isArray(diff.cambiosEnCoincidentes) ? diff.cambiosEnCoincidentes.length : 0;

        return html`
            <div role="status" style="padding:12px;border-radius:8px;background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.35);color:#fde68a;font-size:0.84rem;line-height:1.5;">
                <strong>Respaldo guardado para revisión en Revisiones.</strong><br>
                No se modificó la obra activa en Supabase ni tus datos locales en SA.
                <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:10px;font-size:0.78rem;color:#fef3c7;">
                    <span>Coinciden: <strong>${diff.coincidenPorId ?? 0}</strong></span>
                    <span>Nuevos en SA: <strong>${newCount}</strong></span>
                    <span>Posibles duplicados: <strong>${dupCount}</strong></span>
                    <span>Solo en Supabase: <strong>${onlySupaCount}</strong></span>
                    ${changedCount > 0 ? html`<span>Con cambios: <strong>${changedCount}</strong></span>` : ''}
                </div>
                <div style="margin-top:6px;font-size:0.78rem;color:#fde68a;">
                    Abre <strong>Revisiones</strong> para confirmar la asociación y resolver cualquier equivalencia de empleados.
                </div>
            </div>
        `;
    }

    _buildMarkup() {
        const opPreview = this._previewOperational();
        const finPreview = this._isLinkFlow() ? null : this._previewFinances();
        const canFinances = this._canPublishFinances();
        const summary = opPreview?.summary || {
            employeeCount: 0,
            holidayCount: 0,
            dayHoursCount: 0,
            hasPeriod: false,
            closureCount: 0
        };
        const finSummary = finPreview?.summary || { salaryCount: 0, loanCount: 0 };
        const isLinkedView = this._isLinkedView();
        const isLinkFlow = this._isLinkFlow();
        const isCreateFlow = this._isCreateFlow();
        const isApprovedOwner = this.accountInfo?.owner?.estado === 'aprobado';

        let actionLabel = 'Publicar ahora';
        if (this.publishing) {
            actionLabel = isLinkFlow ? 'Verificando y enviando...' : (isCreateFlow ? 'Creando obra...' : 'Publicando...');
        } else if (isLinkFlow) {
            actionLabel = this.pendingLinkResult ? 'Solicitud enviada'
                : this.review ? 'Enviar a Revisiones' : 'Comparar personal';
        } else if (isCreateFlow) {
            actionLabel = 'Crear obra y publicar';
        }

        const canSubmit = Boolean(
            !this.publishing
            && !this.loadingAccount
            && (!this.financesClient?.me || Boolean(this.accountInfo && !this.accountError))
            && (!isLinkFlow || !this.pendingLinkResult)
            && (!isCreateFlow || isApprovedOwner)
            && (isLinkFlow ? Boolean(opPreview?.payload?.personal) : Boolean(opPreview || finPreview))
        );

        return html`
            <div class="sa-pub-root" style="display:flex;flex-direction:column;gap:14px;">
                ${this.loadingAccount ? html`
                    <div style="padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;font-size:0.84rem;color:#94a3b8;">
                        Consultando tus obras disponibles en Supabase...
                    </div>
                ` : ''}

                ${this.accountError ? html`
                    <div style="padding:9px 12px;border-radius:8px;background:rgba(251,191,36,0.12);color:#fde68a;font-size:0.82rem;">
                        ${this.accountError} Puedes ingresar el código destino manualmente abajo.
                    </div>
                ` : ''}

                ${isLinkedView
                    ? this._renderLinkedCard()
                    : (this.accountInfo
                        ? this._renderUnlinkedSelector()
                        : html`
                            <label style="display:flex;flex-direction:column;gap:4px;font-size:0.82rem;color:#cbd5e1;">
                                <span>Obra destino en Supabase</span>
                                <input type="text" data-pub-target value="${this.targetProjectId}" placeholder="Ej. PRJ-mtrwcg20-24o3"
                                       ${this.publishing ? 'disabled' : ''}
                                       style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                                <small style="color:#64748b;">Normalmente coincide con tu obra activa; cámbialo solo si tu obra local está vinculada a otro ID en Supabase.</small>
                            </label>
                        `)}

                ${isLinkFlow ? (this.pendingLinkResult ? '' : this._renderReview(summary.employeeCount)) : html`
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

                ${this.previewError ? html`
                    <p role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.35);color:#fde68a;font-size:0.82rem;line-height:1.45;">
                        ⚠️ ${this.previewError}
                    </p>
                ` : ''}

                ${canFinances ? html`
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
                ` : html`
                    <div style="padding:8px 12px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;font-size:0.78rem;color:#94a3b8;">
                        Tu rol en esta obra es <strong>Revisor</strong>: puedes publicar el respaldo operativo (personal, calendario y cierres). Sueldos y préstamos privados solo los publica el Administrador.
                    </div>
                `}

                `}
                ${this.errorMessage ? html`
                    <p role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#fca5a5;font-size:0.86rem;">
                        ${this.errorMessage}
                    </p>
                ` : ''}

                ${this._renderPendingLinkResult()}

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
                    <button type="button" class="btn-primary" data-pub-submit ${canSubmit ? '' : 'disabled'}
                            style="padding:8px 14px;border-radius:8px;">
                        ${actionLabel}
                    </button>
                </div>
            </div>
        `;
    }

    _bindEvents() {
        const root = this.modal?.element?.querySelector('.sa-pub-root');
        if (!root) return;

        root.querySelector('[data-compare-linked]')?.addEventListener('click', async () => {
            this.publishing = true;
            this.errorMessage = '';
            this.review = null;
            this._renderBody();
            try {
                await this._reviewOrSend(this.targetProjectId, this._previewOperational(true)?.payload.personal, true);
            } catch (error) {
                this.errorMessage = error.message;
            } finally {
                this.publishing = false;
                this._renderBody();
            }
        });

        root.querySelector('[data-pub-change-binding]')?.addEventListener('click', () => {
            this.changingBinding = true;
            this.review = null;
            this.mode = 'link';
            this.errorMessage = '';
            this.pendingLinkResult = null;
            this._renderBody();
        });

        root.querySelector('[data-pub-cancel-binding]')?.addEventListener('click', () => {
            this.changingBinding = false;
            this.review = null;
            if (this.linkedProject?.sa_project_id) {
                this.targetProjectId = this.linkedProject.sa_project_id;
            }
            this.errorMessage = '';
            this.pendingLinkResult = null;
            this._renderBody();
        });

        root.querySelectorAll('[data-pub-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                this.mode = btn.getAttribute('data-pub-mode') || 'link';
                this.review = null;
                this.errorMessage = '';
                this.pendingLinkResult = null;
                this._renderBody();
            });
        });

        root.querySelectorAll('[data-pub-pick-project]').forEach(radio => {
            radio.addEventListener('change', (e) => {
                this.pendingLinkResult = null;
                this.targetProjectId = String(e.target.value || '').trim();
                this.review = null;
                const picked = this._selectedProject();
                if (picked && picked.rol !== 'admin') {
                    this.includeSalaries = false;
                    this.includeLoans = false;
                }
                this._renderBody();
            });
        });

        root.querySelector('[data-pub-new-name]')?.addEventListener('input', (e) => {
            this.newProjectName = e.target.value;
        });

        root.querySelector('[data-pub-target]')?.addEventListener('change', (e) => {
            this.targetProjectId = e.target.value.trim();
            this.pendingLinkResult = null;
            this.review = null;
            this._renderBody();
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
        root.querySelector('[data-pub-qr-scan]')?.addEventListener('click', () => {
            this._startQrScanner();
        });
        root.querySelector('[data-pub-qr-stop]')?.addEventListener('click', () => {
            this._stopQrScanner();
            this._renderBody();
        });
        root.querySelector('[data-pub-invite-input]')?.addEventListener('input', (e) => {
            this.inviteCodeDraft = e.target.value;
        });
        root.querySelector('[data-pub-invite-send]')?.addEventListener('click', () => {
            this.handleRequestInviteAccess();
        });
        root.querySelector('[data-pub-submit]')?.addEventListener('click', () => {
            this.handlePublish();
        });
        root.querySelector('[data-pub-close]')?.addEventListener('click', () => {
            this.close();
        });
    }

    _stopQrScanner() {
        if (this._scanTimer !== null) {
            clearInterval(this._scanTimer);
            this._scanTimer = null;
        }
        if (this._scanStream) {
            this._scanStream.getTracks().forEach(track => track.stop());
            this._scanStream = null;
        }
        const video = this.modal?.element?.querySelector('[data-pub-qr-video]');
        if (video) video.srcObject = null;
        this.scanningQr = false;
    }

    async _startQrScanner() {
        const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        const Detector = globalThis.BarcodeDetector;
        if (!mediaDevices?.getUserMedia || typeof Detector !== 'function') {
            this.inviteStatus = 'Este navegador no soporta escaneo QR directo. Escanea con la cámara de tu teléfono o pega el enlace de Revisiones abajo.';
            this._renderBody();
            return;
        }
        this._stopQrScanner();
        this.scanningQr = true;
        this.inviteStatus = 'Abriendo cámara para escanear el QR de Revisiones...';
        this._renderBody();

        const video = this.modal?.element?.querySelector('[data-pub-qr-video]');
        if (!video) {
            this.scanningQr = false;
            return;
        }

        try {
            this._scanStream = await mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' } },
                audio: false
            });
            video.srcObject = this._scanStream;
            await video.play().catch(() => undefined);
            this.inviteStatus = 'Apunta la cámara al código QR de Revisiones.';
            const statusNode = this.modal?.element?.querySelector('[data-pub-invite-input]')?.closest('details')?.querySelector('[role="status"]');
            if (statusNode) statusNode.textContent = this.inviteStatus;

            const detector = new Detector({ formats: ['qr_code'] });
            let checking = false;
            this._scanTimer = setInterval(async () => {
                if (checking || !video || video.readyState < 2) return;
                checking = true;
                try {
                    const codes = await detector.detect(video);
                    const match = Array.isArray(codes)
                        ? codes.map(c => extractRevisionesInviteCode(c?.rawValue)).find(Boolean)
                        : '';
                    if (match) {
                        this._stopQrScanner();
                        this.inviteCodeDraft = match;
                        await this.handleRequestInviteAccess();
                    }
                } catch {
                    // Ignorar errores transitorios de frame.
                } finally {
                    checking = false;
                }
            }, 350);
        } catch {
            this._stopQrScanner();
            this.inviteStatus = 'No se pudo abrir la cámara. Revisa los permisos o pega el enlace de invitación.';
            this._renderBody();
        }
    }

    async handleRequestInviteAccess() {
        const code = extractRevisionesInviteCode(this.inviteCodeDraft);
        if (!code) {
            this.inviteStatus = 'Escanea o pega un enlace/código de invitación de Revisiones válido.';
            this._renderBody();
            return;
        }
        if (typeof this.accessClient?.requestAccess !== 'function') {
            this.inviteStatus = 'El servicio de invitaciones no está disponible.';
            this._renderBody();
            return;
        }
        this.inviteStatus = 'Enviando solicitud de acceso a Revisiones...';
        this._renderBody();
        try {
            const res = await this.accessClient.requestAccess({
                codigo: code,
                destino: 'revision',
                enviar: true
            });
            const obra = res?.obra || 'la obra';
            if (res?.estado === 'aprobada') {
                this.inviteCodeDraft = '';
                this.inviteStatus = `Acceso aprobado para ${obra}. Actualizando tus obras...`;
                await this.loadAccountContext();
            } else if (res?.estado === 'pendiente') {
                this.inviteStatus = `Solicitud enviada para ${obra}. Pide al administrador que la apruebe en Revisiones.`;
                this._renderBody();
            } else {
                this.inviteStatus = `Estado para ${obra}: ${res?.estado || 'registrada'}.`;
                this._renderBody();
            }
        } catch (error) {
            this.inviteStatus = error?.message || 'No se pudo procesar la invitación.';
            this._renderBody();
        }
    }

    _renderReview(count) {
        const review = this.review;
        const matches = review?.rows.filter(r => r.title === 'Coincide') || [];
        const differences = review?.rows.filter(r => r.title !== 'Coincide') || [];
        return html`<section style="padding:14px;background:#0f172a;border:1px solid #334155;border-radius:12px;color:#e2e8f0;overflow-wrap:anywhere;">
            <strong>${count} empleados en SA</strong>
            ${review ? html`
                <p aria-live="polite">Destino · ${review.name} · ${review.target}</p>
                <p>${matches.length} coincidencias por ID · ${differences.length} registros por revisar</p>
                ${[differences, matches].map((rows, i) => rows.length ? html`
                    <details ${i ? '' : 'open'}>
                        <summary style="cursor:pointer;padding:10px 0;color:#7dd3fc;">${i ? 'Coincidencias' : 'Revisar identidades'}</summary>
                        <ul tabindex="0" style="max-height:26vh;overflow:auto;list-style:none;margin:0;padding:0;">
                            ${rows.map(row => html`<li style="padding:9px 0;border-top:1px solid #334155;">
                                <strong>${row.title}</strong>
                                ${row.local ? html`<div>SA · ${row.local}</div>` : ''}
                                ${row.remote ? html`<div>Supabase · ${row.remote}</div>` : ''}
                            </li>`)}
                        </ul>
                    </details>` : '')}
                ${this._isLinkedView() ? html`<p>Consulta de identidades sin cambios. Las equivalencias provienen del historial disponible en Revisiones.</p>` : html`<p>Al enviar, Revisiones recibirá identificadores, números, nombres, puesto principal y estado. El personal se actualizará al aprobar la solicitud.</p>`}
            ` : html`<p>Compara los números y nombres antes de enviar. La comparación solo consulta datos.</p>`}
            ${this._isLinkFlow() ? html`<small>La vinculación excluye sueldos, préstamos, calendario y cierres.</small>` : ''}
        </section>`;
    }

    async _reviewOrSend(target, personal, readOnly = false) {
        if (!personal?.employees?.length || !this.origenSaId || !this._selectedProject()) {
            throw new Error('Selecciona una obra autorizada y una obra local con personal.');
        }
        const previous = this.review;
        if (this.scope?.enabled && this.scope.projectId !== this.origenSaId) {
            throw new Error('Vuelve a seleccionar la obra local.');
        }
        const next = await reviewLink(this.financesClient, this.revisionClient, personal, target, readOnly);
        if (this.closed || !(readOnly ? this._isLinkedView() : this._isLinkFlow()) || target !== this.targetProjectId) return;
        if (this.readCurrent) {
            const current = await this.readCurrent();
            const fresh = buildSaPublicationPayload({
                ...current, saProjectId: target, origenSaId: this.origenSaId,
                includeCalendar: false, includeClosures: false
            });
            if (JSON.stringify(fresh.payload.personal?.employees) !== JSON.stringify(personal.employees)) {
                throw new Error('El personal local cambió. Vuelve a abrir la conexión.');
            }
        }
        if (this.closed || target !== this.targetProjectId) return;
        this.review = next;
        if (readOnly || !previous) return;
        if (previous.signature !== next.signature) {
            this.errorMessage = 'Los datos cambiaron. Revisa la comparación actualizada antes de continuar.';
            return;
        }
        this.review = null;
        const result = await this.financesClient.requestLink({
            sa_project_id: target, origen_sa_id: this.origenSaId,
            origen_nombre: this.origenNombre || null, exportado_en: personal.generatedAt,
            personal, forzar_staging: true
        });
        if (result?.modo !== 'pendiente_revision') throw new Error('Comprueba la solicitud en Revisiones.');
        this.pendingLinkResult = result;
        this.notify?.('Solicitud pendiente de aprobación en Revisiones.', 'info');
    }

    async handlePublish() {
        if (this.publishing || this.loadingAccount || this.closed || this.pendingLinkResult) return;
        if (this.financesClient?.me && (!this.accountInfo || this.accountError)) return;
        const exportedAt = new Date().toISOString();
        const isLinkFlow = this._isLinkFlow();
        const isCreateFlow = this._isCreateFlow();
        const targetId = this._effectiveTargetId();
        const origenId = this._effectiveOrigenId(targetId);

        let opBuilt = null;
        let finBuilt = null;

        try {
            if (isLinkFlow || this.includePersonal || this.includeCalendar || this.includeClosures) {
                opBuilt = buildSaPublicationPayload({
                    saProjectId: targetId,
                    origenSaId: origenId,
                    employees: this.employees,
                    positions: this.positions,
                    settings: this.settings,
                    dayHoursConfig: this.dayHoursConfig,
                    payrollClosures: this.payrollClosures,
                    scope: this.scope,
                    exportedAt,
                    includePersonal: isLinkFlow ? true : this.includePersonal,
                    includeCalendar: !isLinkFlow && this.includeCalendar,
                    includeClosures: !isLinkFlow && this.includeClosures
                });
            }
            if (!isLinkFlow && this._canPublishFinances() && (this.includeSalaries || this.includeLoans)) {
                finBuilt = buildSaFinancesPayload({
                    saProjectId: targetId,
                    origenSaId: origenId,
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
        this.pendingLinkResult = null;
        this._renderBody();

        try {
            if (isLinkFlow) {
                await this._reviewOrSend(targetId, opBuilt.payload.personal);
                return;
            }

            if (isCreateFlow && typeof this.financesClient?.registerProject === 'function') {
                const createdName = String(this.newProjectName || this.origenNombre || 'Mi obra').trim();
                await this.financesClient.registerProject({
                    saProjectId: targetId,
                    nombre: createdName
                });
                const createdProject = {
                    sa_project_id: targetId,
                    nombre: createdName,
                    empresa: this.accountInfo?.owner?.empresa || null,
                    rol: 'admin',
                    origenes: [origenId],
                    conteos: { empleados: opBuilt?.summary?.employeeCount ?? 0, tarjetas: 0 },
                    ultima_sync: exportedAt
                };
                if (!this.projects.some(p => p.sa_project_id === targetId)) {
                    this.projects = [createdProject, ...this.projects];
                }
                this.linkedProject = createdProject;
                this.targetProjectId = targetId;
                this.changingBinding = false;
                saveStoredBinding(this.origenSaId, {
                    targetProjectId: targetId,
                    nombre: createdName,
                    empresa: createdProject.empresa,
                    rol: 'admin'
                });
            }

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
            this.review = null;
            this.errorMessage = error?.message || 'No se pudo publicar el respaldo en Supabase.';
        } finally {
            this.publishing = false;
            this._renderBody();
        }
    }
}

export default SaPublicationModal;
