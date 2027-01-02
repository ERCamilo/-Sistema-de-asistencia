import { isLocalVoiceRecord } from './VoiceEnginePreference.js';
import { validVoiceDate } from './VoiceActionDrafts.js';

export { normalizeVoiceName, resolveVoiceEmployees } from './VoiceMatching.js';

export const VOICE_LIMITS = Object.freeze({ maxBytes: 10 * 1024 * 1024, maxDurationMs: 60000 });
export const VOICE_ENDPOINT_PREFIX = 'sa-voice-endpoint:';
export const VOICE_DEV_ENDPOINT = 'http://100.91.16.14:5678/webhook/sa-voice-v1-dev';
export const VOICE_ENDPOINT = 'https://n8n.erlin.do/webhook/sa-voice-v1-dev';
export const VOICE_TEST_ENDPOINT = 'https://n8n.erlin.do/webhook-test/sa-voice-v1-dev';
export const VOICE_DEV_ORIGIN = 'http://127.0.0.1:8080';

export function isVoiceEndpointAllowed(value, origin = globalThis.location?.origin) {
    try {
        const url = new URL(value);
        if (url.username || url.password) return false;
        return url.protocol === 'https:' || (origin === VOICE_DEV_ORIGIN && url.href === VOICE_DEV_ENDPOINT);
    } catch (_) { return false; }
}
export const LOAN_FIELDS = ['principal', 'interestRate', 'interestIncluded', 'installmentMode', 'installmentCount', 'installmentFrequencyWeeks', 'startDate', 'concept'];
const INTENTS = ['crear_nota', 'registrar_abono', 'buscar_empleado', 'crear_prestamo', 'registrar_gasto_caja_chica', 'abrir_asistencia', 'abrir_prestamos', 'desconocida'];
export function createVoiceContext(date = new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const get = key => parts.find(x => x.type === key).value;
    return { language: 'es-DO', timeZone, localDate: `${get('year')}-${get('month')}-${get('day')}` };
}

function invalid() { throw Object.assign(new Error('Respuesta de voz incompatible. Conservamos el audio para reintentar.'), { code: 'INVALID_RESPONSE' }); }
const nullableString = value => value === null || (typeof value === 'string' && value.length <= 2000);
export function readVoiceResponse(data, requestId) {
    const r = data?.result;
    if (data?.ok !== true || data.schemaVersion !== 1 || data.requestId !== requestId || !r || !INTENTS.includes(r.intent) || typeof r.transcript !== 'string' || r.transcript.length > 16000 || typeof r.needsReview !== 'boolean') invalid();
    if (!r.employee || !nullableString(r.employee.spokenName) || !nullableString(r.employee.spokenNumber)) invalid();
    if (!Array.isArray(r.issues) || r.issues.length > 50 || r.issues.some(x => !x || typeof x.code !== 'string' || typeof x.message !== 'string' || !nullableString(x.field))) invalid();
    let loan = null;
    if ((r.intent === 'crear_prestamo' && !r.extracted) || r.loan != null) {
        if (!r.loan || typeof r.loan !== 'object') invalid();
        loan = {};
        for (const field of LOAN_FIELDS) {
            const v = r.loan[field];
            if (['principal', 'interestRate', 'installmentCount', 'installmentFrequencyWeeks'].includes(field)) {
                if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) invalid();
            } else if (field === 'interestIncluded') {
                if (v !== null && typeof v !== 'boolean') invalid();
            } else if (field === 'installmentMode') {
                if (v !== null && !['lump', 'installments'].includes(v)) invalid();
            } else if (!nullableString(v)) invalid();
            loan[field] = v;
        }
    }
    let pettyCash;
    if ((r.intent === 'registrar_gasto_caja_chica' && !r.extracted) || r.pettyCash != null) {
        if (!r.pettyCash || typeof r.pettyCash !== 'object') invalid();
        pettyCash = {};
        for (const field of ['amount', 'concept', 'date', 'note', 'spokenCategory', 'paidTo']) {
            const v = r.pettyCash[field];
            if (field === 'amount' ? v !== null && (typeof v !== 'number' || !Number.isFinite(v)) : !nullableString(v)) invalid();
            pettyCash[field] = v;
        }
        if (pettyCash.date !== null) {
            const date = new Date(`${pettyCash.date}T12:00:00Z`);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(pettyCash.date) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== pettyCash.date) invalid();
        }
        if (r.intent === 'registrar_gasto_caja_chica' && !r.extracted && (r.loan != null || r.employee.spokenName !== null || r.employee.spokenNumber !== null)) invalid();
    }
    let extracted;
    if (r.extracted != null) {
        if (typeof r.extracted !== 'object' || Array.isArray(r.extracted)) invalid();
        extracted = {};
        for (const field of ['amount', 'spokenName', 'spokenNumber', 'concept', 'note', 'date', 'paidTo', 'spokenCategory']) {
            const value = r.extracted[field] ?? null;
            if (field === 'amount' ? value !== null && (typeof value !== 'number' || !Number.isFinite(value)) : !nullableString(value)) invalid();
            extracted[field] = value;
        }
    }
    if (['crear_nota', 'registrar_abono'].includes(r.intent) && (r.loan != null || r.pettyCash != null || r.intent === 'crear_nota' && r.payment != null || r.intent === 'registrar_abono' && r.note != null)) invalid();
    const actions = {};
    for (const [key, fields] of Object.entries({ note: ['text', 'date'], payment: ['amount', 'date', 'note', 'spokenLoanNumber', 'channel', 'payrollDate'] })) {
        if (r[key] == null) {
            if (r.intent === (key === 'note' ? 'crear_nota' : 'registrar_abono')) invalid();
            continue;
        }
        if (typeof r[key] !== 'object' || Array.isArray(r[key]) || Object.keys(r[key]).some(k => !fields.includes(k))) invalid();
        actions[key] = {};
        for (const field of fields) {
            const value = r[key][field] ?? null;
            if (field === 'amount' ? value !== null && (typeof value !== 'number' || !Number.isFinite(value)) : !nullableString(value)) invalid();
            if (['date', 'payrollDate'].includes(field) && value !== null && !validVoiceDate(value)) invalid();
            if (field === 'channel' && value !== null && !['payroll', 'cash', 'transfer'].includes(value)) invalid();
            actions[key][field] = value;
        }
    }
    return { ...actions, transcript: r.transcript, intent: r.intent, employee: { spokenName: r.employee.spokenName, spokenNumber: r.employee.spokenNumber }, loan, ...(pettyCash ? { pettyCash } : {}), ...(extracted ? { extracted } : {}), needsReview: r.needsReview, issues: r.issues.map(x => ({ code: x.code.slice(0, 100), field: x.field, message: x.message.slice(0, 1000) })) };
}

export const voiceHardBlocked = result => !!result?.issues?.some(x => /NEGAT|MULTIPLE_ACTIONS|^LOCAL_INVALID_DATE$/.test(x.code));
export function voiceBlocked(result) {
    return !result || result.intent === 'desconocida' || voiceHardBlocked(result);
}
export function voiceDraftReady(draft) {
    return draft && ['principal', 'interestRate', 'interestIncluded', 'installmentMode', 'startDate'].every(k => draft[k] !== null && draft[k] !== '') && (draft.installmentMode !== 'installments' || ['installmentCount', 'installmentFrequencyWeeks'].every(k => draft[k] !== null && draft[k] !== ''));
}

export async function voiceBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onerror = () => reject(Error('No se pudo leer el audio local.'));
        reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(blob);
    });
}

export async function sendVoiceRecording({ url, record, getToken, fetchImpl = globalThis.fetch, timeoutMs = 90000, externalSignal = null, origin = globalThis.location?.origin }) {
    if (isLocalVoiceRecord(record)) throw Object.assign(Error('Una grabación local nunca se envía a Gemini.'),{code:'LOCAL_ONLY'});
    if (!isVoiceEndpointAllowed(url, origin)) throw Error('Usa HTTPS o el endpoint Tailscale de desarrollo desde http://127.0.0.1:8080.');
    if (record.audio && (record.audio.size > VOICE_LIMITS.maxBytes || record.durationMs > VOICE_LIMITS.maxDurationMs)) throw Error('El audio supera el límite de 60 segundos o 10 MiB.');
    const fileBase64 = record.fileBase64 || await voiceBase64(record.audio);
    const controller = new AbortController();
    let rejectCancelled;
    const cancelled = new Promise((_, reject) => { rejectCancelled = reject; });
    const onCancelled = () => rejectCancelled(new DOMException('Envío cancelado', 'AbortError'));
    controller.signal.addEventListener('abort', onCancelled, { once: true });
    const bounded = promise => Promise.race([promise, cancelled]);
    const abort = () => controller.abort();
    externalSignal?.addEventListener('abort', abort, { once: true });
    if (externalSignal?.aborted) controller.abort();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const idToken = await bounded(getToken(attempt === 1));
            if (controller.signal.aborted) throw new DOMException('Envío cancelado', 'AbortError');
            if (!idToken) throw Object.assign(Error('Inicia sesión para procesar el audio.'), { status: 401 });
            const response = await bounded(fetchImpl(url, { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schemaVersion: 1, requestId: record.requestId, fileBase64, mimeType: record.mimeType, fileName: record.fileName, idToken, context: record.context }) }));
            if (response.status === 401 && attempt === 0) continue;
            let raw = '', data = null;
            if (typeof response.text === 'function') {
                raw = await bounded(response.text());
                try { data = JSON.parse(raw); } catch (_) { /* Some proxies return plain text. */ }
            } else data = await bounded(response.json().catch(() => null));
            if (!response.ok || data?.ok === false) {
                const retryHeader = response.headers?.get('Retry-After');
                const delay = retryHeader ? (Number.isFinite(Number(retryHeader)) ? Number(retryHeader) * 1000 : Date.parse(retryHeader) - Date.now()) : 0;
                const code = String(data?.error?.code || data?.code || `HTTP_${response.status}`).slice(0, 100);
                const messages = { 401: 'La sesión no pudo renovarse. Vuelve a iniciar sesión.', 403: 'Acceso denegado. Revisa los permisos del workflow o Cloudflare Access.', 429: 'Límite de solicitudes. Espera antes de reintentar.', 413: 'El audio supera los límites del servicio.', 415: 'El servicio no admite este formato de audio.' };
                let detail = data?.error?.message || data?.message || (typeof data?.error === 'string' ? data.error : '') || (!/<(?:!doctype|html|head|body|script)\b/i.test(raw) ? raw : '');
                detail = typeof detail === 'string' ? detail : '';
                // Show the provider's message, without retaining echoed authentication/audio.
                for (const secret of [idToken, fileBase64]) if (secret?.length >= 20) detail = detail.split(secret).join('[omitido]');
                detail = detail.trim().slice(0, 1200);
                const diagnosis = `HTTP ${response.status} · ${code}${detail ? ': ' + detail : ''}`;
                throw Object.assign(Error(`${messages[response.status] || 'No se pudo procesar el audio. Conservamos el borrador.'}\n${diagnosis}`), { code, status: response.status, retryAfterMs: Math.max(0, delay || (response.status === 429 ? 30000 : 0)), retryable: response.status === 429 || response.status >= 500 || code === 'REQUEST_IN_PROGRESS' || data?.error?.retryable === true });
            }
            return readVoiceResponse(data, record.requestId);
        }
    } catch (error) {
        if (error.name === 'AbortError' || !error.status && !error.code) throw Object.assign(Error(error.name === 'AbortError' ? 'El procesamiento tardó demasiado. Puedes reintentar.' : 'No se pudo conectar con n8n. Revisa la conexión y la preflight.'), { code: error.name === 'AbortError' ? 'PROCESSING_TIMEOUT' : 'NETWORK_ERROR', retryable: true });
        throw error;
    } finally { clearTimeout(timer); controller.signal.removeEventListener('abort', onCancelled); externalSignal?.removeEventListener('abort', abort); }
}
