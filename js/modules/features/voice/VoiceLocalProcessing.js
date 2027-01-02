import { decodeVoiceTestAudio, transcribeTinyASR } from './VoiceTinyASR.js';
import { interpretLocalVoice } from './VoiceLocalIntent.js';
import { isLocalVoiceRecord } from './VoiceEnginePreference.js';
export async function processLocalVoiceRecord(record, {signal,onProgress=()=>{},decode=decodeVoiceTestAudio,transcribe=transcribeTinyASR}={}) {
    if(!isLocalVoiceRecord(record)) throw Error('La grabación no fue creada para el motor local.');
    const guard=()=>{if(signal?.aborted)throw new DOMException('Procesamiento local cancelado.','AbortError');};
    guard(); const {pcm}=await decode(record.audio); guard();
    const response=await transcribe(pcm,{signal,onProgress,timeoutMs:85000}); guard();
    return interpretLocalVoice(response.transcript,record.requestId,record.context);
}
