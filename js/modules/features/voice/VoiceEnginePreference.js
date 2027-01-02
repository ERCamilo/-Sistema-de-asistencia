// Experimental, device/account-local preference. Never part of state.settings.
const PREFIX = 'sa-voice-engine-pilot:';
export const LOCAL_VOICE_REQUEST_PREFIX = 'asr-local:';
export const localVoiceRequestId = uuid => LOCAL_VOICE_REQUEST_PREFIX + uuid;
export const isLocalVoiceRequest = id => typeof id === 'string' && id.startsWith(LOCAL_VOICE_REQUEST_PREFIX);
export const isLocalVoiceRecord = record => !!record && (record.voiceEngine === 'local' || isLocalVoiceRequest(record.requestId));
export function getVoiceEngine(uid, storage) {
    if (!uid) return 'gemini';
    try { return (storage ?? globalThis.localStorage).getItem(PREFIX + uid) === 'local' ? 'local' : 'gemini'; }
    catch (_) { return 'local'; } // If the preference cannot be read, never silently upload.
}
export function setVoiceEngine(uid, mode, storage) {
    if (!uid || !['local','gemini'].includes(mode)) throw Error('Selecciona una cuenta y un motor válido.');
    const target = storage ?? globalThis.localStorage;
    target.setItem(PREFIX + uid, mode);
    if (target.getItem(PREFIX + uid) !== mode) throw Error('No se pudo conservar el motor de voz.');
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('sa:voice-engine-changed', {detail: {uid,mode}}));
    return mode;
}
export const isVoiceEngineStorageKey = key => key == null || key.startsWith(PREFIX);
