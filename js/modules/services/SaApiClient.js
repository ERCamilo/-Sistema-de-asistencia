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
    ACCION_DESCONOCIDA: 'Esta versión del servidor no soporta la acción solicitada.',
    NO_DISPONIBLE: 'El servidor de Revisiones no está disponible en este momento.'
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

    async pullConfirmedDays({ saProjectId, desde, hasta, since = null, signal } = {}) {
        const params = { sa_project_id: saProjectId, desde, hasta };
        if (since) params.since = since;
        return await this.request('pull_confirmed_days', params, { signal });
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

export const saApiClient = new SaApiClient();
export default SaApiClient;
