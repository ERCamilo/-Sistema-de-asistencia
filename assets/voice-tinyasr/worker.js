/* TinyASR pilot: single-threaded WASM bridge, based on upstream web demo.
 * Upstream pinned at 82df8aaa266baacd80f54f80459028dd24e55b31 (Apache-2.0).
 * No account, audio, transcript or identifiers leave this worker.
 */
'use strict';
const CACHE = 'sa-tinyasr-pilot-82df8aaa';
const FILES = {
    'tinyasr.wasm': 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
    'vad.bin': '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
    'model.part0': 'a74084ea80fd0420c2278d2e25aa32ad4699eeadb8f0fc63cd67dc15c9cf47dd',
    'model.part1': 'e6458ee8a48503989fddeadb2d8419e7cd862d8f8436a4757dae5f997c3e4921'
};
const progress = message => postMessage({ type: 'progress', message });
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const verified = async (bytes, expected) => hex(await crypto.subtle.digest('SHA-256', bytes)) === expected;
async function asset(name) {
    const url = new URL(name, self.location.href);
    const cache = await caches.open(CACHE).catch(() => null);
    let response = await cache?.match(url.href);
    if (response) {
        const bytes = await response.arrayBuffer();
        if (await verified(bytes, FILES[name])) return bytes;
        await cache.delete(url.href);
    }
    response = await fetch(url.href, { cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw Error('No se pudo descargar el modelo local. Conéctate y reintenta.');
    const bytes = await response.arrayBuffer();
    if (!await verified(bytes, FILES[name])) throw Error('El archivo del modelo no pasó la verificación de integridad.');
    await cache?.put(url.href, new Response(bytes)).catch(() => {});
    return bytes;
}
async function unpack(parts) {
    return new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
function joinWords(words) {
    let text = '';
    for (const word of words) {
        if (typeof word?.text !== 'string') throw Error('Respuesta local incompatible.');
        text += text && !word.join && !/^\s|^[.,;:!?]/.test(word.text) ? ' ' + word.text : word.text;
    }
    return text.trim();
}
async function loadEngine() {
    progress('Preparando TinyASR (primera descarga ≈ 35 MB)…');
    const wasm = await asset('tinyasr.wasm');
    const vad = await unpack([await asset('vad.bin')]);
    const first = await asset('model.part0');
    progress('Modelo: descargando segunda parte…');
    const second = await asset('model.part1');
    const model = await unpack([first, second]);
    progress('Cargando modelo de español…');
    const instance = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } });
    const x = instance.instance.exports;
    const mem = () => new Uint8Array(x.memory.buffer);
    const str = p => {
        if (!p) return '';
        const bytes = mem(), end = bytes.indexOf(0, p);
        if (end < p) throw Error('Respuesta local incompleta.');
        return new TextDecoder().decode(bytes.subarray(p, end));
    };
    const put = data => { const p = x.tinyasr_alloc(data.byteLength); if (!p) throw Error('Memoria insuficiente para TinyASR.'); mem().set(data, p); return [p, data.byteLength]; };
    const free = ([p,n]) => x.tinyasr_dealloc(p,n);
    const a = put(new Uint8Array(model)), v = put(new Uint8Array(vad)), e = put(new Uint8Array(512));
    let handle;
    try { handle = x.tinyasr_load(a[0], a[1], v[0], v[1], e[0], e[1]); if (!handle) throw Error(str(e[0]) || 'No se cargó TinyASR.'); }
    finally { free(a); free(v); free(e); }
    return { x, str, put, free, handle };
}
async function recognize(pcm) {
    if (!(pcm instanceof Float32Array) || !pcm.length || pcm.length > 16000 * 61) throw Error('La grabación local no es válida.');
    const { x, str, put, free, handle } = await loadEngine();
    const lang = put(new TextEncoder().encode('es\0')), err = put(new Uint8Array(512));
    let file;
    try { file = x.tinyasr_file_new(handle, lang[0], 4, err[0], err[1]); if (!file) throw Error(str(err[0]) || 'No se inició TinyASR.'); }
    finally { free(lang); free(err); }
    const words = [];
    const drain = () => { for (let p; (p = x.tinyasr_file_next(file));) { const batch = JSON.parse(str(p)); if (!Array.isArray(batch)) throw Error('Resultado local incompatible.'); words.push(...batch); } };
    const start = performance.now();
    try {
        progress('Transcribiendo en este dispositivo…');
        for (let offset = 0; offset < pcm.length; offset += 80000) {
            const chunk = pcm.subarray(offset, Math.min(offset + 80000, pcm.length));
            const p = x.tinyasr_alloc(chunk.byteLength);
            if (!p) throw Error('Memoria insuficiente para procesar el audio.');
            try { new Float32Array(x.memory.buffer,p,chunk.length).set(chunk); x.tinyasr_file_push(file,p,chunk.length); }
            finally { x.tinyasr_dealloc(p,chunk.byteLength); }
            drain();
        }
        x.tinyasr_file_finish(file); drain();
        return { transcript: joinWords(words), inferenceMs: Math.round(performance.now() - start) };
    } finally { x.tinyasr_file_free(file); }
}
// Streaming is display-only. The existing file pass remains the authority.
let live = null, starting = false;
async function startLive() {
    const engine = await loadEngine();
    const {x, str, put, free, handle} = engine;
    const lang = put(new TextEncoder().encode('es\0')), err = put(new Uint8Array(512));
    let session;
    try {
        session = x.tinyasr_session_new(handle, lang[0], x.tinyasr_clock(), 4, 0, err[0], err[1]);
        if (!session) throw Error(str(err[0]) || 'No se inició la transcripción en vivo.');
    } finally { free(lang); free(err); }
    live = {...engine, session, committed: [], open: [], tail: [], samples: 0};
    postMessage({type:'live-ready'});
}
function liveAudio(pcm) {
    if (!live || !(pcm instanceof Float32Array) || !pcm.length || pcm.length > 16000 || live.samples + pcm.length > 16000 * 61) throw Error('Audio en vivo incompatible.');
    live.samples += pcm.length;
    const {x,str,put,free,session} = live;
    const buf=put(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    let events;
    try { events=JSON.parse(str(x.tinyasr_session_push(session,buf[0],pcm.length))); }
    finally { free(buf); }
    for (const e of events) {
        if (e.type==='commit') { live.committed.push(...e.words); live.open=[]; live.tail=[]; }
        else if (e.type==='replace') { live.committed=[...e.words]; live.open=[]; live.tail=[]; }
        else if (e.type==='partial') { live.open=e.open || []; live.tail=e.tail || []; }
    }
    postMessage({type:'live-text',text:joinWords([...live.committed,...live.open,...live.tail]).slice(0,16000)});
}
self.onmessage = async ({ data }) => {
    try {
        if (data?.type === 'live-start' && !starting && !live) { starting=true; await startLive(); }
        else if (data?.type === 'live-audio') liveAudio(data.pcm);
        else if (data?.type === 'transcribe' && !starting && !live) postMessage({ type: 'result', ...await recognize(data.pcm) });
    } catch (error) { postMessage({ type: 'error', message: String(error?.message || 'Error de TinyASR').slice(0,300) }); }
};
