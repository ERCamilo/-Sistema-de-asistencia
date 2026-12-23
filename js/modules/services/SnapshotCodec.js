/**
 * 📦 SnapshotCodec.js — snapshots grandes SIN Firebase Storage.
 *
 * Incidente 2026-07-11: el bucket de Storage nunca se aprovisionó, así que
 * todo snapshot >800KB fallaba tras ~2 min de reintentos del SDK y la "red
 * de seguridad" no existía para este dataset. El estado es JSON repetitivo:
 * gzip lo reduce ~10x y, aun con el +33% de base64, entra cómodo en un
 * documento normal de Firestore (límite ~1MB).
 *
 * Puro y sin dependencias: usa los codecs nativos del navegador
 * (CompressionStream / DecompressionStream, disponibles en todos los
 * navegadores modernos). Si faltan, supportsGzipCodec() devuelve false y el
 * caller decide su fallback (Storage o error honesto).
 */

export function supportsGzipCodec() {
    return typeof CompressionStream !== 'undefined' &&
        typeof DecompressionStream !== 'undefined' &&
        typeof ReadableStream !== 'undefined' &&
        typeof TextEncoder !== 'undefined';
}

async function _pipeBytes(bytes, transform) {
    const source = new ReadableStream({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        }
    });
    const reader = source.pipeThrough(transform).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

// btoa/atob trabajan sobre "binary strings"; el paso por bloques evita
// reventar el límite de argumentos de String.fromCharCode con buffers
// grandes.
function _bytesToBase64(bytes) {
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
}

function _base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export const DEFAULT_MAX_DECOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MiB

/** Comprueba si los bytes comienzan con la cabecera mágica GZIP (0x1F 0x8B). */
export function isGzipBytes(input) {
    const bytes = input instanceof Uint8Array
        ? input
        : (input instanceof ArrayBuffer ? new Uint8Array(input) : null);
    return Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
}

/** Comprime texto UTF-8 o bytes a GZIP binario (sin overhead Base64). */
export async function gzipBytes(textOrBytes) {
    if (!supportsGzipCodec()) {
        throw new Error('Este navegador no soporta compresión GZIP nativa.');
    }
    const bytes = typeof textOrBytes === 'string'
        ? new TextEncoder().encode(textOrBytes)
        : (textOrBytes instanceof Uint8Array ? textOrBytes : new Uint8Array(textOrBytes));
    return _pipeBytes(bytes, new CompressionStream('gzip'));
}

/**
 * Descomprime GZIP binario aplicando un límite estricto de expansión (`maxBytes`)
 * durante la lectura en streaming para evitar bombas de descompresión.
 */
export async function gunzipBytes(input, { maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES } = {}) {
    if (!supportsGzipCodec()) {
        throw new Error('Este navegador no soporta descompresión GZIP nativa.');
    }
    const gzipped = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!isGzipBytes(gzipped)) {
        throw new Error('El archivo no tiene una cabecera GZIP válida.');
    }
    const limit = Number(maxBytes);
    const hasLimit = Number.isFinite(limit) && limit > 0;

    const source = new ReadableStream({
        start(controller) {
            controller.enqueue(gzipped);
            controller.close();
        }
    });
    const reader = source.pipeThrough(new DecompressionStream('gzip')).getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (hasLimit && total > limit) {
                try { await reader.cancel('decompressed-size-limit'); } catch (_) { /* noop */ }
                throw new Error(`El respaldo comprimido excede el límite seguro descomprimido (${Math.round(limit / (1024 * 1024))} MiB).`);
            }
            chunks.push(value);
        }
    } catch (error) {
        if (error?.message && error.message.includes('límite seguro')) throw error;
        throw new Error('El archivo GZIP está dañado o truncado.');
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

/**
 * Decodifica bytes de un archivo de respaldo detectando JSON vs GZIP por
 * cabecera mágica (no por extensión).
 */
export async function decodeBackupFileBytes(bufferOrBytes, { maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES } = {}) {
    const raw = bufferOrBytes instanceof Uint8Array
        ? bufferOrBytes
        : new Uint8Array(bufferOrBytes);
    const compressed = isGzipBytes(raw);
    const plainBytes = compressed ? await gunzipBytes(raw, { maxBytes }) : raw;
    const text = new TextDecoder().decode(plainBytes);
    return {
        text,
        compressed,
        inputBytes: raw.length,
        outputBytes: plainBytes.length
    };
}

/** Comprime un string (UTF-8) con gzip y lo devuelve como base64. */
export async function gzipToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    const gzipped = await _pipeBytes(bytes, new CompressionStream('gzip'));
    return _bytesToBase64(gzipped);
}

/** Inversa exacta de gzipToBase64. */
export async function gunzipFromBase64(b64) {
    const gzipped = _base64ToBytes(b64);
    const bytes = await _pipeBytes(gzipped, new DecompressionStream('gzip'));
    return new TextDecoder().decode(bytes);
}

/**
 * Trocea un string en partes de como máximo `chunkSize` caracteres.
 * Se usa cuando incluso el base64 comprimido excede el límite de un doc
 * de Firestore (incidente 2026-11-16: estado de ~16MB).
 */
export function splitIntoChunks(str, chunkSize) {
    const size = Number(chunkSize);
    if (!Number.isFinite(size) || size <= 0) {
        throw new Error('splitIntoChunks: chunkSize debe ser > 0');
    }
    const text = String(str ?? '');
    const parts = [];
    for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
    return parts;
}

/** Inversa de splitIntoChunks. Lanza si falta algún trozo. */
export function joinChunks(parts) {
    if (!Array.isArray(parts)) throw new Error('joinChunks: se esperaba un arreglo');
    parts.forEach((p, i) => {
        if (typeof p !== 'string') throw new Error(`joinChunks: falta el trozo ${i}`);
    });
    return parts.join('');
}

/** Id del documento-trozo `index` de un snapshot (hermano en la colección). */
export function chunkDocId(snapshotId, index) {
    return `${snapshotId}__chunk_${index}`;
}

export default {
    supportsGzipCodec, gzipToBase64, gunzipFromBase64,
    DEFAULT_MAX_DECOMPRESSED_BYTES, isGzipBytes, gzipBytes, gunzipBytes, decodeBackupFileBytes,
    splitIntoChunks, joinChunks, chunkDocId
};
