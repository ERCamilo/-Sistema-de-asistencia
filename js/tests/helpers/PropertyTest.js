/**
 * Motor determinista de Property-Based Testing sin dependencias externas (PBT-A).
 * Requisito SDD: REQ-R1A-07 (NASA Power of 10: cotas explicitas, funciones <=45 lineas).
 */

const MAX_RUNS = 50000;
const MAX_SHRINK_STEPS = 200;

export function createRng(seed = 0x5A17C0DE) {
    let state = (seed >>> 0) || 1;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function randInt(rng, min, max) {
    return min + Math.floor(rng() * (max - min + 1));
}

export function pick(rng, list) {
    return list[randInt(rng, 0, list.length - 1)];
}

export function arbString(rng, maxLen = 40) {
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./:&<>"\'`';
    const len = randInt(rng, 0, maxLen);
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[randInt(rng, 0, alphabet.length - 1)];
    return out;
}

const XSS_TOKENS = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>',
    '<iframe src="javascript:alert(1)">', '" onmouseover="alert(1)" x="',
    "' onfocus='alert(1)' y='", 'javascript:alert(1)', 'JaVaScRiPt:alert(1)',
    'javascript&#58;alert(1)', 'javascript&colon;alert(1)', 'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>', '//evil.example/x', '\\evil.example/x',
    '/\\evil.example/x', '<!--><script>alert(1)</script>',
    '</noscript><img src=x onerror=1>', '&amp;&lt;&quot;&#39;', '`template${1}`',
    '\u0000\u0007\u001f', '\u202e\u00e1\u00f1\u2603'
];

export function arbXssString(rng) {
    const parts = randInt(rng, 1, 4);
    let out = '';
    for (let i = 0; i < parts; i++) {
        out += rng() < 0.65 ? pick(rng, XSS_TOKENS) : arbString(rng, 18);
    }
    return out;
}

export function arbArray(itemGen, maxLen = 12) {
    return (rng) => {
        const len = randInt(rng, 0, maxLen);
        const list = [];
        for (let i = 0; i < len; i++) list.push(itemGen(rng));
        return list;
    };
}

export function arbForgedObject(rng) {
    const mode = randInt(rng, 0, 5);
    if (mode === 0) return JSON.parse(`{"__html":${JSON.stringify(arbXssString(rng))},"toString":"nope"}`);
    if (mode === 1) return Object.assign(Object.create(null), { toString: arbXssString(rng) });
    if (mode === 2) return { [Symbol.for('SafeHtml')]: true, toString: () => arbXssString(rng) };
    if (mode === 3) return { nodeType: 1, nodeName: 'DIV', attributes: [{ name: 'onerror', value: 'alert(1)' }], childNodes: [] };
    if (mode === 4) return { toString() { throw new Error('boom'); } };
    return pick(rng, [null, undefined, false, true, 0, -0, NaN, Infinity, -Infinity, Symbol('s')]);
}

function shrinkValue(value, predicate) {
    if (typeof value !== 'string' && !Array.isArray(value)) return value;
    let cur = value;
    for (let step = 0; step < MAX_SHRINK_STEPS && cur.length > 1; step++) {
        const mid = Math.floor(cur.length / 2);
        const left = cur.slice(0, mid);
        const right = cur.slice(mid);
        if (failsPredicate(left, predicate)) cur = left;
        else if (failsPredicate(right, predicate)) cur = right;
        else break;
    }
    return cur;
}

function failsPredicate(value, predicate) {
    try {
        return predicate(value) === false;
    } catch (_) {
        return true;
    }
}

export function forAll(generator, predicate, { runs = 500, seed = 20261207 } = {}) {
    if (typeof generator !== 'function' || typeof predicate !== 'function') {
        throw new TypeError('forAll requires generator and predicate functions');
    }
    if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) {
        throw new RangeError(`runs must be an integer between 1 and ${MAX_RUNS}`);
    }
    const rng = createRng(seed);
    for (let i = 0; i < runs; i++) {
        const sample = generator(rng);
        let failureError = null;
        let passed = false;
        try {
            passed = predicate(sample) !== false;
        } catch (err) {
            failureError = err;
        }
        if (!passed) {
            const minimal = shrinkValue(sample, predicate);
            const reason = failureError ? failureError.message : 'predicate returned false';
            throw new Error(`PBT failure (seed=${seed}, run=${i + 1}): ${reason}; counterexample=${describeSample(minimal)}`);
        }
    }
    return runs;
}

function describeSample(sample) {
    if (typeof sample === 'symbol') return sample.toString();
    try { return JSON.stringify(sample); } catch (_) { return Object.prototype.toString.call(sample); }
}
