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
const LIVE_PREFIX='sa-voice-live-transcript-pilot:';
export function getVoiceLiveTranscript(uid, storage) {
    if(!uid)return false;
    try{return (storage??globalThis.localStorage).getItem(LIVE_PREFIX+uid)==='1';}catch(_){return false;}
}
export function setVoiceLiveTranscript(uid,enabled,storage) {
    if(!uid||typeof enabled!=='boolean')throw Error('Selecciona una cuenta.');
    const target=storage??globalThis.localStorage;
    target.setItem(LIVE_PREFIX+uid,enabled?'1':'0');
    if(getVoiceLiveTranscript(uid,target)!==enabled)throw Error('No se pudo conservar la opción.');
    return enabled;
}
export const isVoiceEngineStorageKey = key => key == null || key.startsWith(PREFIX);
