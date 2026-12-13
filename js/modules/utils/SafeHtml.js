/**
 * SafeHtml.js — Nucleo Poka-Yoke para composicion segura de HTML sin dependencias.
 * Trazabilidad SDD: REQ-R1A-01, REQ-R1A-02, REQ-R1A-03, REQ-R1A-04, REQ-R1A-05, REQ-R1A-06, REQ-R1A-08.
 * NASA Power of 10: funciones <=45 lineas, cotas explicitas, cero dependencias.
 */

const ENTITY_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
    '\u0000': '\uFFFD'
};

const HTML_ESCAPE_RE = /[&<>"'\u0000]/g;
const MAX_DEPTH = 16;
const MAX_ITEMS = 10000;
const ALLOWED_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);

// Marca infalsificable privada al modulo (REQ-R1A-02).
const SAFE_HTML_VALUES = new WeakMap();
const SAFE_HTML_PROTO = Object.freeze(Object.create(null, {
    constructor: { value: undefined, enumerable: false },
    toString: {
        value() {
            return SAFE_HTML_VALUES.get(this) ?? '';
        },
        enumerable: false
    }
}));

function makeSafeHtml(htmlString) {
    const box = Object.create(SAFE_HTML_PROTO);
    SAFE_HTML_VALUES.set(box, htmlString);
    return Object.freeze(box);
}

function safeObjectFallback(value) {
    try {
        return Object.prototype.toString.call(value);
    } catch (_) {
        // Proxy revocado o getter [Symbol.toStringTag] lanzador: marcador seguro (REQ-R1A-03).
        return '[object Object]';
    }
}

function coerceRawToString(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value);
    try {
        return String(value);
    } catch (_) {
        try {
            const json = JSON.stringify(value);
            if (typeof json === 'string') return json;
        } catch (__) {
            return safeObjectFallback(value);
        }
        return safeObjectFallback(value);
    }
}

function isArraySafe(value) {
    try {
        return Array.isArray(value);
    } catch (_) {
        return false;
    }
}

function hasIteratorSafe(value) {
    try {
        return typeof value?.[Symbol.iterator] === 'function';
    } catch (_) {
        return false;
    }
}

export function escapeHTML(input) {
    if (input === null || input === undefined) return '';
    return coerceRawToString(input).replace(HTML_ESCAPE_RE, (ch) => ENTITY_MAP[ch]);
}

export function isSafeHtml(value) {
    return typeof value === 'object' && value !== null && SAFE_HTML_VALUES.has(value);
}

export function toSafeHtmlString(value) {
    if (isSafeHtml(value)) return SAFE_HTML_VALUES.get(value);
    if (typeof value === 'string') return value;
    throw new TypeError('Se esperaba SafeHtml o string');
}

export function unsafeHtml(raw, reason) {
    if (typeof raw !== 'string') {
        throw new TypeError('unsafeHtml requiere un string HTML como primer argumento');
    }
    if (typeof reason !== 'string' || reason.trim().length === 0) {
        throw new TypeError('unsafeHtml requiere una justificacion no vacia (REQ-R1A-04)');
    }
    return makeSafeHtml(raw);
}

export function safeUrl(url) {
    if (typeof url !== 'string') return '';
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /["'<>]/.test(cleaned) || cleaned.startsWith('//') || cleaned.startsWith('\\') || cleaned.startsWith('/\\')) {
        return '';
    }
    if (/^(?:\/(?![/\\])|\.{1,2}\/|#)/.test(cleaned)) return cleaned;
    const head = cleaned.split(/[/?#]/)[0];
    if (head.includes(':')) {
        const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
        return schemeMatch && ALLOWED_URL_SCHEMES.has(schemeMatch[1].toLowerCase()) ? cleaned : '';
    }
    const beforePathOrQuery = cleaned.split(/[/?]/)[0];
    if (/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);|&#/i.test(beforePathOrQuery)) return '';
    return cleaned;
}

function formatScalar(value) {
    if (isSafeHtml(value)) return SAFE_HTML_VALUES.get(value);
    if (value === null || value === undefined || value === false) return '';
    if (value === 0) return '0';
    return escapeHTML(value);
}

function flattenArrayBounded(rootArray, skipNullish) {
    if (rootArray.length > MAX_ITEMS) {
        throw new RangeError(`Se excedio MAX_ITEMS (${MAX_ITEMS})`);
    }
    const parts = [];
    const stack = [{ arr: rootArray, idx: 0, depth: 0 }];
    let visited = 0;

    while (stack.length > 0) {
        const frame = stack[stack.length - 1];
        if (frame.idx >= frame.arr.length) {
            stack.pop();
            continue;
        }
        const item = frame.arr[frame.idx++];
        visited++;
        if (visited > MAX_ITEMS) {
            throw new RangeError(`Se excedio MAX_ITEMS (${MAX_ITEMS})`);
        }
        if (isArraySafe(item)) {
            const nextDepth = frame.depth + 1;
            if (nextDepth > MAX_DEPTH) {
                throw new RangeError(`Se excedio MAX_DEPTH (${MAX_DEPTH})`);
            }
            if (item.length > MAX_ITEMS) {
                throw new RangeError(`Se excedio MAX_ITEMS (${MAX_ITEMS})`);
            }
            stack.push({ arr: item, idx: 0, depth: nextDepth });
            continue;
        }
        if (skipNullish && (item === null || item === undefined || item === false)) {
            continue;
        }
        parts.push(formatScalar(item));
    }
    return parts;
}

function snapshotTemplateSegments(strings, valueCount) {
    if (!isArraySafe(strings)) {
        throw new TypeError('html debe invocarse como tagged template literal');
    }
    const rawDesc = Object.getOwnPropertyDescriptor(strings, 'raw');
    const raw = rawDesc && 'value' in rawDesc ? rawDesc.value : null;
    if (!isArraySafe(raw) || !Object.isFrozen(strings) || !Object.isFrozen(raw)) {
        throw new TypeError('html requiere arreglos de plantilla congelados');
    }
    if (strings.length !== raw.length || strings.length !== valueCount + 1) {
        throw new TypeError('Longitud invalida de plantilla en html');
    }
    const segments = new Array(strings.length);
    for (let i = 0; i < strings.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(strings, i);
        if (!desc || !('value' in desc) || typeof desc.value !== 'string') {
            throw new TypeError('Cada segmento de plantilla en html debe ser string de datos');
        }
        segments[i] = desc.value;
    }
    return segments;
}

export function html(strings, ...values) {
    const segments = snapshotTemplateSegments(strings, values.length);
    let result = segments[0];
    for (let i = 0; i < values.length; i++) {
        const val = values[i];
        const rendered = isArraySafe(val)
            ? flattenArrayBounded(val, false).join('')
            : formatScalar(val);
        result += rendered + segments[i + 1];
    }
    return makeSafeHtml(result);
}

function boundedIterableToArray(iterable) {
    const out = [];
    for (const item of iterable) {
        if (out.length >= MAX_ITEMS) {
            throw new RangeError(`Se excedio MAX_ITEMS (${MAX_ITEMS})`);
        }
        out.push(item);
    }
    return out;
}

export function safeJoin(items, separator = '') {
    if (items === null || items === undefined || items === false) {
        return makeSafeHtml('');
    }
    if (typeof items === 'string' || (!isArraySafe(items) && !hasIteratorSafe(items))) {
        throw new TypeError('safeJoin requiere un arreglo o iterable de items');
    }
    const list = isArraySafe(items) ? items : boundedIterableToArray(items);
    const parts = flattenArrayBounded(list, true);
    const sep = (separator === null || separator === undefined)
        ? ''
        : (isSafeHtml(separator) ? SAFE_HTML_VALUES.get(separator) : escapeHTML(separator));
    return makeSafeHtml(parts.join(sep));
}
