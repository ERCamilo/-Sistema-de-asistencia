import { VoiceRecorder } from './VoiceRecorder.js';
import { createVoiceContext, sendVoiceRecording, VOICE_LIMITS } from './VoiceCore.js';
import { decodeVoiceTestAudio, transcribeTinyASR } from './VoiceTinyASR.js';
import { escapeHTML } from '../../utils/Sanitize.js';

// Deliberately isolated from VoiceStore and the business-operation adapters.
// A test can compare the exact same audio, never create drafts or modify balances.
export class VoiceEngineLab {
    constructor(adapter, { guard, decode = decodeVoiceTestAudio, local = transcribeTinyASR, remote = sendVoiceRecording, Recorder = VoiceRecorder } = {}) {
        Object.assign(this, { adapter, guard, decode, local, remote, Recorder });
        this.mode = 'local'; this.results = {}; this.epoch = 0;
    }
    open() {
        this.guard(); this.dialog = document.createElement('dialog');
        this.dialog.className = 'voice-settings-dialog'; this.dialog.setAttribute('aria-label','Prueba de motores de voz');
        this.dialog.innerHTML = '<header class="vs-modal-header"><div class="vs-modal-heading"><h2>Prueba de voz</h2><small>Comparación experimental</small></div><button type="button" data-lab="close" aria-label="Cerrar">Cerrar</button></header><div class="vs-modal-body"><p class="vs-help">Usa datos ficticios. La prueba no guarda operaciones ni modifica saldos.</p><div class="vs-segmented" role="group" aria-label="Motor de prueba"><button type="button" class="vs-segment" data-lab="local">Local · TinyASR</button><button type="button" class="vs-segment" data-lab="gemini">Gemini</button></div><p class="vs-help" data-lab-mode></p><div class="vs-control-group"><button type="button" class="vs-setting-row" data-lab="record">Grabar audio</button><label class="vs-setting-row"><span>O elegir audio de prueba</span><input type="file" accept="audio/*" data-lab-file></label></div><audio controls hidden></audio><p role="status" data-lab-status></p><button type="button" class="vs-setting-row" data-lab="run">Procesar</button><div data-lab-results></div></div>';
        document.body.append(this.dialog);
        this.dialog.addEventListener('click', event => { const action = event.target.closest('[data-lab]')?.dataset.lab; if (action) this.perform(action); });
        this.dialog.addEventListener('change', event => { if (event.target.hasAttribute('data-lab-file') && event.target.files?.[0]) { try { this.setAudio(event.target.files[0]); } catch (error) { this.status = error.message; this.render(); } } });
        this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
        this.dialog.showModal(); this.render(); return this;
    }
    setAudio(audio) {
        this.guard(); if (this.busy || this.recording) return;
        if (!audio?.size || audio.size > VOICE_LIMITS.maxBytes) throw Error('Elige un audio de hasta 10 MiB y 60 segundos.');
        if (this.url) URL.revokeObjectURL(this.url);
        this.audio = audio; this.context = createVoiceContext(); this.results = {}; this.prepared = null; this.url = URL.createObjectURL(audio);
        const player = this.dialog.querySelector('audio'); player.src = this.url; player.hidden = false;
        this.status = 'Audio listo para comparar.'; this.render();
    }
    async perform(action) {
        if (action === 'close') { this.close(); return; }
        if (!this.dialog || this.busy) return;
        try {
            this.guard();
            if (action === 'record') {
                if (this.recording) { this.recorder.stop(); return; }
                this.recording = true; this.status = 'Grabando…'; this.render();
                const epoch = this.epoch;
                this.recorder = new this.Recorder({ onComplete: capture => { if (!this.dialog || epoch !== this.epoch) return; this.recording = false; try { this.setAudio(capture.audio); } catch (error) { this.status = error.message; this.render(); } },
                    onError: error => { if (!this.dialog || epoch !== this.epoch) return; this.recording = false; this.status = error.message; this.render(); } });
                await this.recorder.start(); return;
            }
            if (this.recording) return;
            if (['local','gemini'].includes(action)) { this.mode = action; this.status = ''; this.render(); return; }
            if (action !== 'run' || !this.audio) return;
            const epoch = this.epoch, mode = this.mode, start = performance.now();
            this.busy = true; this.controller = new AbortController(); const signal = this.controller.signal;
            this.status = mode === 'local' ? 'Preparando audio local…' : 'Preparando envío explícito a Gemini…'; this.render();
            const check = () => { if (!this.dialog || epoch !== this.epoch || signal.aborted) throw new DOMException('Prueba cancelada.', 'AbortError'); this.guard(); };
            const prepared = this.prepared || await this.decode(this.audio); check(); this.prepared = prepared;
            let result;
            if (mode === 'local') {
                result = await this.local(prepared.pcm, { signal, onProgress: message => { if (this.dialog && epoch === this.epoch) { this.status = message; this.render(); } } });
            } else {
                // No implicit retry/fallback to Gemini, no operations or identifiers beyond the existing authenticated voice contract.
                const mimeType = this.audio.type;
                if (!mimeType) throw Error('El archivo no indica un formato de audio compatible.');
                const extension = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('wav') ? 'wav' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mpeg') ? 'mp3' : 'webm';
                result = await this.remote({ url: this.adapter.getEndpoint(), record: { audio: this.audio, durationMs: prepared.durationMs, mimeType, fileName: 'voice.' + extension, context: this.context, requestId: crypto.randomUUID() }, externalSignal: signal, getToken: async force => { check(); const token = await this.adapter.getUser().getIdToken(force); check(); return token; } });
            }
            check(); this.results[mode] = { transcript: result.transcript, intent: result.intent || null, inferenceMs: result.inferenceMs, elapsedMs: Math.round(performance.now() - start) };
            this.status = 'Prueba finalizada. Ninguna operación fue registrada.';
        } catch (error) { if (this.dialog) { this.recording = false; this.status = error.message || 'No se pudo completar la prueba.'; } }
        finally { if (this.dialog && action !== 'record') { this.busy = false; this.controller = null; } if (this.dialog) this.render(); }
    }
    render() {
        if (!this.dialog) return;
        const disabled = !!(this.busy || this.recording);
        for (const mode of ['local','gemini']) { const el = this.dialog.querySelector('[data-lab='+mode+']'); el.setAttribute('aria-pressed', String(this.mode === mode)); el.disabled = disabled; }
        this.dialog.querySelector('[data-lab-mode]').textContent = this.mode === 'local' ? 'Audio privado. Primera descarga ≈ 35 MB; después funciona sin conexión si el modelo sigue disponible.' : 'Al pulsar Enviar, el audio se enviará al servicio actual de Gemini. Usa únicamente datos ficticios.';
        this.dialog.querySelector('[data-lab-status]').textContent = this.status || '';
        const record = this.dialog.querySelector('[data-lab=record]'); record.textContent = this.recording ? 'Detener grabación' : 'Grabar audio'; record.disabled = !!this.busy;
        this.dialog.querySelector('[data-lab-file]').disabled = disabled;
        const run = this.dialog.querySelector('[data-lab=run]'); run.disabled = disabled || !this.audio; run.textContent = this.mode === 'local' ? 'Transcribir localmente' : 'Enviar a Gemini';
        this.dialog.querySelector('[data-lab-results]').innerHTML = ['local','gemini'].filter(mode => this.results[mode]).map(mode => {
            const r = this.results[mode]; return '<section class="vs-control-group"><h3>'+ (mode === 'local' ? 'TinyASR · local' : 'Gemini') +'</h3><p>'+escapeHTML(r.transcript || 'Sin voz reconocida')+'</p><p class="vs-help">'+(r.elapsedMs/1000).toFixed(2)+' s totales'+(Number.isFinite(r.inferenceMs)?' · '+(r.inferenceMs/1000).toFixed(2)+' s de inferencia':'')+(r.intent?' · intención: '+escapeHTML(r.intent):' · solo transcripción')+'</p></section>';
        }).join('');
    }
    close() {
        this.epoch++; this.controller?.abort(); this.recorder?.cancel(); this.busy = false; this.recording = false;
        if (this.url) URL.revokeObjectURL(this.url);
        this.url = null; this.audio = null; this.prepared = null; this.results = {};
        const dialog = this.dialog; this.dialog = null; if (dialog) { if (dialog.open) dialog.close(); dialog.remove(); }
    }
}
