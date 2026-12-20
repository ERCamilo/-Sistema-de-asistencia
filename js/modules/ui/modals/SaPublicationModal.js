import { Modal } from '../../components/Modal.js';
import { saApiClient, accesoApiClient, revisionApiClient } from '../../services/SaApiClient.js';
import { assertComparison, connectionFor, prepareConnection, readOnlyComparison } from '../../services/SaLinkReview.js';
import { renderConnections, placeConnectionFooter } from './SaConnectionsView.js';

const UUID_V4_RE = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;
export function extractRevisionesInviteCode(raw) {
    return UUID_V4_RE.exec(String(raw || '').trim())?.[0]?.toLowerCase() || '';
}

function defaultBlocks(local) {
    return { people: !!local.employees.length, calendar: false, closures: false, name: false, salary: false, loans: false };
}

/** Una conexión pertenece al par origen/destino devuelto por la cuenta activa.
 * No se persiste un destino elegido en el navegador ni se publica al abrir. */
export class SaPublicationModal {
    constructor({ api = saApiClient, revisionClient = revisionApiClient, accessClient = accesoApiClient, readCurrent, observe, notify,
        onReceive = () => window.openRevisionesAttendanceImport?.(), problem, ...local } = {}) {
        this.api = api;
        this.revisionClient = revisionClient;
        this.accessClient = accessClient;
        this.local = { employees: [], positions: [], leaders: [], settings: {}, payrollClosures: [], ...local };
        this.origin = this.local.saProjectId;
        this.newProjectName = this.local.projectName || '';
        this.readCurrent = readCurrent || (() => this.local);
        this.observe = observe;
        this.notify = notify;
        this.onReceive = onReceive;
        this.problem = problem;
        this.abort = new AbortController();
        this.signal = this.abort.signal;
        this.blocks = defaultBlocks(this.local);
        this.choices = new Map();
        this.projects = [];
        this.screen = 'choose';
        this.inviteCodeDraft = '';
        this._scanTimer = null;
    }

    open() {
        this.modal = new Modal({
            title: 'Conexiones de la obra', size: 'large', content: renderConnections(this),
            onClose: () => {
                this.abort.abort();
                this.unsubscribe?.();
                this._stopQrScanner();
                this.review = this.remote = null;
                this.choices.clear();
            }
        });
        this.modal.open();
        this.modal.element.classList.add('sa-connect-layer');
        this.modal.element.addEventListener('click', e => this._click(e));
        this.modal.element.addEventListener('change', e => this._change(e.target));
        this.modal.element.addEventListener('input', e => this._input(e.target));
        this.unsubscribe = this.observe?.(() => this.close());
        if (!this.problem) this.loadAccountContext();
        return this;
    }

    close() {
        this.modal?.close();
    }

    _renderBody(reset = false) {
        if (this.signal.aborted) return;
        const body = this.modal.element.querySelector('.modal-body');
        const active = document.activeElement;
        const focus = body.contains(active) ? ['data-con','data-project','data-pair','data-block','data-more-pairs']
            .find(attr => active.hasAttribute(attr)) : null;
        const top = body.scrollTop;
        body.innerHTML = String(renderConnections(this));
        placeConnectionFooter(body);
        body.scrollTop = reset ? 0 : top;
        if (!reset && focus) {
            const next = [...body.querySelectorAll('[' + focus + ']')].find(el => el.getAttribute(focus) === active.getAttribute(focus));
            next?.focus({ preventScroll: true });
        } else if (reset && !this.busy) {
            const heading = body.querySelector('[role="alert"], [role="status"], h3, .sc-kicker');
            if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
        }
    }

    async _read() {
        const local = await this.readCurrent();
        if (this.signal.aborted || !this.origin || local.saProjectId !== this.origin) {
            throw new Error('La obra activa o la cuenta cambiaron. Vuelve a abrir Conexiones.');
        }
        return local;
    }

    async _run(message, action) {
        if (this.signal.aborted || this.busy) return;
        this._stopQrScanner();
        this.busy = message;
        this.errorMessage = this.notice = '';
        this._renderBody(true);
        try {
            await action();
        } catch (error) {
            if (this.signal.aborted) return;
            this.errorMessage = error.message || 'No se pudo completar la operación.';
            if (this.screen === 'preview') {
                this.screen = this.linkedProject ? 'home' : 'choose';
                this.review = null;
                this.choices.clear();
            }
        } finally {
            this.busy = '';
            this._renderBody(true);
        }
    }

    loadAccountContext() {
        if (this.busy) return this.loadingAccount;
        if (this.problem) return;
        this.loadingAccount = this._run('Consultando tus obras…', () => this._load());
        return this.loadingAccount;
    }

    async _load(target) {
        this.account = this.project = this.linkedProject = this.remote = this.review = null;
        this.choices.clear();
        this.screen = 'choose';
        const account = await this.api.me({ signal: this.signal });
        this.local = await this._read();
        this.blocks = defaultBlocks(this.local);
        this.linkedProject = connectionFor(account?.proyectos, this.origin);
        this.account = account;
        this.projects = account.proyectos.filter(p => p.sa_project_id && Array.isArray(p.origenes)
            && ['admin', 'revisor', 'revision'].includes(p.rol));
        this.project = this.linkedProject || null;
        if (this.project) {
            this.screen = 'home';
            if (target && target !== this.project.sa_project_id) throw new Error('La obra vinculada cambió. Revisa el destino.');
            return;
        }
        for (const project of this.projects.filter(p => p.vinculaciones_pendientes > 0)) {
            const requests = await this.api.listLinkRequests({ saProjectId: project.sa_project_id, signal: this.signal });
            if (requests?.some(r => r.estado === 'pendiente' && r.origenSaId === this.origin && r.saProjectId === project.sa_project_id)) {
                this.project = project;
                this.screen = 'pending';
                return;
            }
        }
        if (target) throw new Error('Vuelve a consultar tus obras para comprobar el vínculo.');
    }

    async _start(linking) {
        if (!this.project) throw new Error('Elige una obra de Supabase.');
        const id = this.project.sa_project_id;
        let remote;
        try {
            remote = await this.api.inspectConnection({ saProjectId: id, origenSaId: this.origin, signal: this.signal });
        } catch (error) {
            if (error.code !== 'ACCION_DESCONOCIDA') throw error;
            this.local = await this._read();
            this.review = await readOnlyComparison({
                api: this.api, revision: this.revisionClient, local: this.local, project: this.project, signal: this.signal
            });
            await this._read();
            this.mode = this.screen = 'readonly';
            this.remote = null;
            this.page = 0;
            this.showAll = false;
            this.choices.clear();
            return;
        }
        assertComparison(remote, this.origin, id, !linking);
        const local = await this._read();
        this.remote = remote;
        this.local = local;
        this.project = { ...this.project, nombre: remote.nombre, rol: remote.rol };
        this.choices.clear();
        this.mode = linking ? (remote.rol === 'admin' ? 'vincular' : 'solicitar') : 'actualizar';
        if (linking) this._preview();
        else {
            this.blocks = defaultBlocks(local);
            this.screen = 'options';
        }
    }

    _preview(keep = false) {
        this.review = prepareConnection(this.local, this.remote, this.mode, this.blocks, this.choices,
            keep ? this.review.payload.exportado_en : undefined);
        if (!keep) {
            this.showAll = false;
            this.page = 0;
            this.expanded = null;
        }
        this.screen = 'preview';
    }

    async _create() {
        const name = this.newProjectName.trim();
        if (!name || this.account?.owner?.estado !== 'aprobado' || this.linkedProject) throw new Error('Comprueba el nombre y el acceso a la obra.');
        await this._read();
        const account = await this.api.me({ signal: this.signal });
        if (connectionFor(account.proyectos, this.origin)) throw new Error('La obra ya tiene una conexión. Actualiza el estado.');
        await this._read();
        const result = await this.api.registerProject({ saProjectId: this.origin, nombre: name, signal: this.signal });
        if (!result?.creado) throw new Error('Esa obra ya existe. Actualiza el estado para comprobar el vínculo.');
        this.notice = 'Obra registrada. Elige Actualizar obra para enviar datos.';
        await this._load(this.origin);
    }

    async _confirm() {
        const { payload, blocked } = this.review;
        if (blocked) throw new Error('Resuelve las equivalencias antes de confirmar.');
        const local = await this._read();
        const next = prepareConnection(local, this.remote, this.mode, this.blocks, this.choices, payload.exportado_en);
        if (next.blocked || JSON.stringify(payload) !== JSON.stringify(next.payload)) {
            throw new Error('Los datos de SA cambiaron. Vuelve a compararlos antes de confirmar.');
        }
        const result = await this.api.saveConnection(payload, { signal: this.signal });
        if (this.signal.aborted) return;
        if (result?.saProjectId !== this.project.sa_project_id || result.origenSaId !== this.origin) {
            throw new Error('No se pudo verificar la respuesta. Actualiza el estado antes de volver a enviar.');
        }
        const expected = { solicitar: 'pendiente_revision', vincular: 'vinculada', actualizar: 'actualizada' };
        if (result.modo !== expected[this.mode]) throw new Error('Respuesta inesperada. Actualiza el estado.');
        this.review = null;
        this.choices.clear();
        if (this.mode === 'solicitar') {
            this.screen = 'pending';
            this.notice = 'Solicitud enviada. No se publicaron datos financieros.';
        } else {
            const detail = result.personal ? ' Altas · ' + result.personal.insertados + ' · Actualizaciones · ' + result.personal.actualizados + '.' : '';
            const money = result.finanzas ? ' Sueldos · ' + result.finanzas.sueldos + ' · Préstamos · ' + result.finanzas.prestamos + '.' : '';
            this.notice = this.mode === 'vincular'
                ? 'Obra vinculada. Ahora puedes actualizar los datos o recibir asistencia.'
                : 'Obra actualizada en Supabase.' + detail + money;
            const destination = result.saProjectId;
            await this._load(destination);
            if (result.actualizadoEn && this.project) this.project.ultima_sync = result.actualizadoEn;
        }
        if (!this.signal.aborted) this.notify?.(this.notice, 'success');
    }

    handlePublish() {
        if (this.screen === 'preview') return this._run('Guardando en Supabase…', () => this._confirm());
        if (this.screen === 'create') return this._run('Registrando la obra…', () => this._create());
        if (this.screen === 'options') return this._run('Preparando la comparación…', () => this._preview());
        if (this.screen === 'choose' || this.screen === 'home') {
            return this._run('Consultando la obra de destino…', () => this._start(!this.linkedProject));
        }
    }

    _input(el) {
        if (el.matches('[data-pub-invite-input]')) this.inviteCodeDraft = el.value;
        if (el.matches('[data-name]')) {
            this.newProjectName = el.value;
            this.modal.element.querySelector('[data-con="continue"]').disabled = !el.value.trim();
        }
        if (el.matches('[data-search-project]')) {
            const query = el.value.toLowerCase().trim();
            let found = false;
            for (const item of this.modal.element.querySelectorAll('[data-project]')) {
                item.hidden = !item.textContent.toLowerCase().includes(query);
                if (!item.hidden) found = true;
            }
            this.modal.element.querySelector('[data-no-matches]').hidden = found;
        }
    }

    _change(el) {
        if (this.busy || this.screen === 'readonly') return;
        if (el.matches('[data-block]')) {
            this.blocks[el.dataset.block] = el.checked;
            this._renderBody();
        }
        if (el.matches('[data-pair]')) {
            this.choices.set(el.dataset.pair, el.value);
            this._preview(true);
            this._renderBody();
        }
    }

    _click(e) {
        const button = e.target.closest('button');
        if (!button || this.busy || button.disabled || this.signal.aborted || button.hasAttribute('data-modal-close')) return;
        const { con, project, page, morePairs } = button.dataset;
        this.errorMessage = this.notice = '';
        if (con !== 'scan') this._stopQrScanner();
        if (con === 'refresh') return this.loadAccountContext();
        if (con === 'fix') { this.close(); return this.problem?.action?.(); }
        if (con === 'scan') {
            if (!this.scanningQr) return this._startQrScanner();
            this._stopQrScanner();
        }
        if (con === 'invite') return this.handleRequestInviteAccess();
        if (con === 'continue' || con === 'update') return this.handlePublish();
        if (con === 'receive') { this.close(); return this.onReceive(); }
        if (con === 'create' || con === 'existing') {
            this.project = null;
            this.screen = con === 'create' ? 'create' : 'choose';
        }
        if (con === 'delegate') {
            this.mode = 'solicitar';
            this.choices.clear();
            this._preview();
        }
        if (con === 'filter') { this.showAll = !this.showAll; this.page = 0; }
        if (project) this.project = this.projects.find(p => p.sa_project_id === project);
        if (morePairs) this.expanded = morePairs;
        if (page != null) this.page = Number(page);
        if (con === 'back') {
            this.screen = this.screen === 'preview' && this.mode === 'actualizar' ? 'options' : this.linkedProject ? 'home' : 'choose';
            this.review = null;
            this.choices.clear();
        }
        this._renderBody(['back', 'delegate', 'create', 'existing'].includes(con));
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
            const stream = await mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' } },
                audio: false
            });
            if (this.signal.aborted || !this.scanningQr || !video.isConnected) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            this._scanStream = stream;
            video.srcObject = stream;
            await video.play().catch(() => undefined);
            this.inviteStatus = 'Apunta la cámara al código QR de Revisiones.';
            const statusNode = this.modal?.element?.querySelector('[data-pub-invite-input]')?.closest('details')?.querySelector('[role="status"]');
            if (statusNode) statusNode.textContent = this.inviteStatus;

            if (this.signal.aborted || stream !== this._scanStream) return;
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
                    if (match && !this.signal.aborted && this._scanStream === stream) {
                        this._stopQrScanner();
                        this.inviteCodeDraft = match;
                        this.inviteStatus = 'Código leído. Pulsa Solicitar acceso para continuar.';
                        this._renderBody();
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
        if (this.busy || this.signal.aborted) return;
        this.busy = 'Enviando solicitud…';
        this._renderBody();
        try {
            await this._read();
            const res = await this.accessClient.requestAccess({
                codigo: code,
                destino: 'revision',
                enviar: true, signal: this.signal
            });
            if (this.signal.aborted) return;
            const obra = res?.obra || 'la obra';
            if (res?.estado === 'aprobada') {
                this.inviteCodeDraft = '';
                this.inviteStatus = `Acceso aprobado para ${obra}. Actualizando tus obras...`;
                await this._load();
            } else if (res?.estado === 'pendiente') {
                this.inviteStatus = `Solicitud enviada para ${obra}. Pide al administrador que la apruebe en Revisiones.`;
                this._renderBody();
            } else {
                this.inviteStatus = `Estado para ${obra}: ${res?.estado || 'registrada'}.`;
                this._renderBody();
            }
        } catch (error) {
            this.inviteStatus = error?.message || 'No se pudo procesar la invitación.';
        } finally {
            this.busy = '';
            this._renderBody();
        }
    }
}

export default SaPublicationModal;
