import { VOICE_LIMITS } from './VoiceCore.js';

const abortError = () => new DOMException('Prueba cancelada.', 'AbortError');
export async function decodeVoiceTestAudio(audio, { AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext, OfflineAudioContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext } = {}) {
    if (!audio?.size || audio.size > VOICE_LIMITS.maxBytes) throw Error('El audio debe tener menos de 10 MiB.');
    if (!AudioContext || !OfflineAudioContext) throw Error('Este navegador no permite preparar audio local.');
    const ctx = new AudioContext();
    let decoded;
    try { decoded = await ctx.decodeAudioData(await audio.arrayBuffer()); }
    finally { await ctx.close().catch(() => {}); }
    if (!Number.isFinite(decoded.duration) || decoded.duration <= 0 || decoded.duration > 60) throw Error('El audio debe durar hasta 60 segundos.');
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource(); source.buffer = decoded; source.connect(offline.destination); source.start(0);
    const rendered = await offline.startRendering();
    return { pcm: new Float32Array(rendered.getChannelData(0)), durationMs: Math.round(decoded.duration * 1000) };
}
export function transcribeTinyASR(pcm, { signal, onProgress = () => {}, WorkerClass = globalThis.Worker, timeoutMs = 180000 } = {}) {
    if (signal?.aborted) return Promise.reject(abortError());
    if (!WorkerClass) return Promise.reject(Error('Este navegador no admite el motor local.'));
    return new Promise((resolve, reject) => {
        let worker;
        try { worker = new WorkerClass(new URL('./assets/voice-tinyasr/worker.js', document.baseURI)); }
        catch (error) { reject(error); return; }
        let finished = false;
        const finish = (error, result) => {
            if (finished) return;
            finished = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); worker.terminate();
            error ? reject(error) : resolve(result);
        };
        const abort = () => finish(abortError());
        const timer = setTimeout(() => finish(Error('La prueba local superó el tiempo límite. Reintenta.')), timeoutMs);
        signal?.addEventListener('abort', abort, { once: true });
        worker.onmessage = ({ data }) => {
            if (data?.type === 'progress') onProgress(data.message);
            else if (data?.type === 'error') finish(Error(data.message));
            else if (data?.type === 'result' && typeof data.transcript === 'string' && data.transcript.length <= 16000 && Number.isFinite(data.inferenceMs)) finish(null, { transcript: data.transcript, inferenceMs: data.inferenceMs });
            else finish(Error('Respuesta local incompatible.'));
        };
        worker.onerror = () => finish(Error('TinyASR no pudo ejecutarse en este navegador.'));
        try { const copy = new Float32Array(pcm); worker.postMessage({ type: 'transcribe', pcm: copy }, [copy.buffer]); }
        catch (error) { finish(error); }
    });
}
