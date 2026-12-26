/**
 * 🔄 SaApiClient.js
 *
 * Cliente HTTP autenticado con Firebase ID token para la Edge Function `sa-api`
 * en Supabase (esquema `asistencia`).
 *
 * - Usa `Authorization: Bearer <firebase_id_token>` (sin exponer secretos).
 * - Valida que el UID de sesión no cambie durante `getIdToken()`.
 * - Traduce códigos de negocio de `sa-api` a mensajes claros para el usuario.
 */

import { auth } from '../data/firebase.js';
import { APP_CONFIG } from '../config/Config.js';

const ERROR_MESSAGES = Object.freeze({
    AUTH_REQUIRED: 'Inicia sesión para conectar con Revisiones.',
    AUTH_CHANGED: 'La sesión cambió durante la solicitud. Intenta de nuevo.',
    SERVICE_UNAVAILABLE: 'El servicio de Revisiones no está configurado.',
    NETWORK_ERROR: 'No se pudo conectar con Revisiones. Revisa tu conexión.',
    NO_AUTORIZADO: 'Tu cuenta no tiene permiso de revisión en esta obra.',
    PERIODO_CERRADO: 'El rango incluye un periodo cerrado.',
    PARAMETROS_INVALIDOS: 'Los parámetros enviados no son válidos.',
    ACCION_DESCONOCIDA: 'Falta actualizar el servidor de Conexiones. No se envió ningún cambio.',
    SOLICITUD_PENDIENTE: 'Hay una vinculación pendiente. Resuélvela en Revisiones y vuelve a consultar.',
    SIN_VINCULO: 'Primero vincula la obra activa con Supabase en General → Conexiones.',
    BORRADOR_MODIFICADO: 'El borrador de Supabase cambió. Vuelve a consultarlo antes de guardar.',
    OBRA_MODIFICADA: 'La obra cambió en Supabase. Actualiza la comparación antes de confirmar.',
    CONFLICTO_IDENTIDAD: 'Dos fichas podrían corresponder a la misma persona. Revisa las equivalencias y números.',
    EMPLEADO_NO_ENCONTRADO: 'Hay datos de una ficha sin vincular. Incluye el personal al actualizar.',
    EMPLEADOS_CUOTA_EXCEDIDA: 'Se alcanzó el límite de empleados de esta cuenta en Supabase.',
    CUERPO_DEMASIADO_GRANDE: 'El envío es demasiado grande. Actualiza los bloques por separado.',
    SERVICIO_SUSPENDIDO: 'El acceso a esta obra está suspendido.',
    PENDIENTE: 'La solicitud de acceso todavía está pendiente de aprobación.',
    NO_DISPONIBLE: 'El servidor de Revisiones no está disponible en este momento.',
    ORIGEN_YA_VINCULADO_A_OTRA_OBRA: 'Esta obra de SA ya está vinculada a otra obra en Supabase.',
    PROYECTO_YA_REGISTRADO: 'Ya existe una obra registrada con ese identificador en Supabase.',
    OWNER_NO_APROBADO: 'Tu cuenta aún no está aprobada para crear obras nuevas en Supabase.',
    EMPLEADO_DE_OTRO_PROYECTO: 'Uno o más empleados ya pertenecen a otra obra en Supabase.',
    ROSTER_ANTIGUO: 'Supabase ya tiene un respaldo más reciente para esta obra.'
});

export class SaApiError extends Error {
    constructor(message, { status = 0, code = 'SA_API_ERROR', retryable = false } = {}) {
        super(message || ERROR_MESSAGES[code] || 'Error al comunicar con Revisiones');
        this.name = 'SaApiError';
        this.status = status;
        this.code = code;
        this.retryable = retryable;
    }
}

async function defaultGetIdToken() {
    const user = auth?.currentUser;
    if (!user || user.isAnonymous || typeof user.getIdToken !== 'function') {
        throw new SaApiError(ERROR_MESSAGES.AUTH_REQUIRED, { status: 401, code: 'AUTH_REQUIRED' });
    }
    const expectedUid = user.uid;
    const token = await user.getIdToken();
    if (!token || auth?.currentUser?.uid !== expectedUid) {
        throw new SaApiError(ERROR_MESSAGES.AUTH_CHANGED, { status: 401, code: 'AUTH_CHANGED' });
    }
    return token;
}

export class SaApiClient {
    constructor({
        endpoint = APP_CONFIG.SA_API_URL,
        getIdToken = defaultGetIdToken,
        fetchImpl = globalThis.fetch
    } = {}) {
        this.endpoint = String(endpoint || '').trim();
        this.getIdToken = getIdToken;
        // Native fetch requires globalThis as receiver to avoid "Illegal invocation".
        this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl.bind(globalThis) : fetchImpl;
    }

    async request(action, params = {}, { signal } = {}) {
        if (!this.endpoint || typeof this.fetchImpl !== 'function') {
            throw new SaApiError(ERROR_MESSAGES.SERVICE_UNAVAILABLE, { code: 'SERVICE_UNAVAILABLE' });
        }
        const idToken = await this.getIdToken();
        let response;
        try {
            response = await this.fetchImpl(this.endpoint, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${idToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ action, ...params }),
                ...(signal ? { signal } : {})
            });
        } catch (error) {
            if (error?.name === 'AbortError') throw error;
            throw new SaApiError(ERROR_MESSAGES.NETWORK_ERROR, {
                code: 'NETWORK_ERROR',
                retryable: true
            });
        }

        let payload = null;
        try { payload = await response.json(); } catch { payload = null; }

        if (!response.ok || payload?.ok !== true) {
            const code = typeof payload?.error === 'string' ? payload.error : 'SA_API_ERROR';
            const message = ERROR_MESSAGES[code] || `Error de Revisiones (${code})`;
            throw new SaApiError(message, {
                status: response.status,
                code,
                retryable: response.status >= 500 || response.status === 429
            });
        }
        return payload.data;
    }

    async me({ signal } = {}) {
        return await this.request('me', {}, { signal });
    }

    async inspectConnection({ saProjectId, origenSaId, signal }) {
        return this.request('inspect_connection', { sa_project_id: saProjectId, origen_sa_id: origenSaId }, { signal });
    }

    async saveConnection(params, { signal } = {}) {
        // Vincular solo valida identificadores y números. Los nombres y puestos
        // de cada empleado permanecen en el equipo hasta publicar o solicitar revisión.
        if (params.operacion === 'vincular' && params.cambios.personal) {
            const { employees, saProjectId, generatedAt } = params.cambios.personal;
            const personal = { saProjectId, generatedAt,
                employees: employees.map(({ saEmployeeId, number }) => ({ saEmployeeId, number })) };
            params = { ...params, cambios: { ...params.cambios, personal } };
        }
        return this.request('save_connection', params, { signal });
    }

    async registerProject({ saProjectId, nombre = null, signal } = {}) {
        const params = { sa_project_id: saProjectId };
        if (nombre != null && String(nombre).trim()) params.nombre = String(nombre).trim();
        return await this.request('register_project', params, { signal });
    }

    async requestLink(payload, { signal } = {}) {
        return await this.request('request_link', payload, { signal });
    }

    async listLinkRequests({ saProjectId, signal } = {}) {
        return await this.request('list_link_requests', { sa_project_id: saProjectId }, { signal });
    }

    async resolveLinkRequest({ saProjectId, requestId, decision, mapeo = null, nota = null, signal } = {}) {
        const params = {
            sa_project_id: saProjectId,
            request_id: requestId,
            decision
        };
        if (Array.isArray(mapeo)) params.mapeo = mapeo;
        if (nota != null && String(nota).trim()) params.nota = String(nota).trim();
        return await this.request('resolve_link_request', params, { signal });
    }

    async pullConfirmedDays({ saProjectId, origenSaId = null, desde, hasta, since = null, signal } = {}) {
        const params = { sa_project_id: saProjectId, desde, hasta };
        if (origenSaId) params.origen_sa_id = origenSaId;
        if (since) params.since = since;
        return await this.request('pull_confirmed_days', params, { signal });
    }

    async reviewDraft({ saProjectId, origenSaId, desde, hasta, signal, version, days }) {
        const writing = days !== undefined;
        return this.request(writing ? 'save_review_draft' : 'get_review_draft', {
            sa_project_id: saProjectId, origen_sa_id: origenSaId, desde, hasta,
            ...(writing ? { version, days } : {})
        }, { signal });
    }

    async listMiniSubmissions({ saProjectId, desde = null, hasta = null, signal } = {}) {
        const params = { sa_project_id: saProjectId };
        if (desde) params.desde = desde;
        if (hasta) params.hasta = hasta;
        return await this.request('list_mini_submissions', params, { signal });
    }

    async listMiniOperators({ saProjectId, signal } = {}) {
        return await this.request('list_mini_operators', { sa_project_id: saProjectId }, { signal });
    }

    async manageMiniOperator({ saProjectId, operatorUid, nombre = null, activo = true, signal } = {}) {
        const params = {
            sa_project_id: saProjectId,
            operator_uid: operatorUid,
            activo: Boolean(activo)
        };
        if (nombre != null) params.nombre = nombre;
        return await this.request('manage_mini_operator', params, { signal });
    }

    async publishFinances(payload, { signal } = {}) {
        return await this.request('publish_finances', payload, { signal });
    }

    async getFinances({ saProjectId, signal } = {}) {
        return await this.request('get_finances', { sa_project_id: saProjectId }, { signal });
    }
}

export class AccesoApiClient extends SaApiClient {
    constructor({
        endpoint = APP_CONFIG.ACCESO_API_URL,
        getIdToken = defaultGetIdToken,
        fetchImpl = globalThis.fetch
    } = {}) {
        super({ endpoint, getIdToken, fetchImpl });
    }

    async getInbox({ saProjectId, signal } = {}) {
        return await this.request('inbox', { sa_project_id: saProjectId }, { signal });
    }

    async manageLink({ saProjectId, destino = 'mini', operacion = 'generar', signal } = {}) {
        return await this.request('manage_link', {
            sa_project_id: saProjectId,
            destino,
            operacion
        }, { signal });
    }

    async resolveRequest({ saProjectId, id, decision, employeeId = null, signal } = {}) {
        const params = {
            sa_project_id: saProjectId,
            id,
            decision
        };
        if (employeeId != null) params.employee_id = employeeId;
        return await this.request('resolve_request', params, { signal });
    }

    async requestAccess({ codigo, destino = 'revision', enviar = true, numero = null, signal } = {}) {
        const params = {
            codigo,
            destino,
            enviar: Boolean(enviar)
        };
        if (numero != null && String(numero).trim()) params.numero = String(numero).trim();
        return await this.request('request_access', params, { signal });
    }
}

export const saApiClient = new SaApiClient();
export const revisionApiClient = new SaApiClient({ endpoint: APP_CONFIG.REVISION_API_URL });
export const accesoApiClient = new AccesoApiClient();
export default SaApiClient;
