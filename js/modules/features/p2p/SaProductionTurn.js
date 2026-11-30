const CUSTOM_ORIGIN = 'https://asistencia.erlin.do';
const PAGES_ORIGIN = 'https://ercamilo.github.io';
const PAGES_ENTRY = '/-Sistema-de-asistencia/';
const ENDPOINT = 'https://turn-api.erlin.do/turn-creds';
const TIMEOUT_MS = 2000;
const installed = new WeakSet();
const ICE_URI = /^(stuns?|turns?):([a-z0-9.-]+|\[[a-f0-9:]+\])(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i;

function validText(value, limit) {
    return typeof value === 'string' && value.length > 0 && value.length <= limit &&
        value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
}

function parseLease(body, date, elapsedMs) {
    const issuedAt = Date.parse(date);
    if (!Number.isFinite(issuedAt) || new Date(issuedAt).toUTCString() !== date ||
        Math.abs(Date.now() - issuedAt) > 30 * 60_000) return null;

    const { username, credential, ttl, expiresAt, iceServers } = body ?? {};
    const lifetimeMs = expiresAt * 1000 - issuedAt;
    // Allow one second of Date header rounding, but never use it to extend a lease.
    if (!validText(username, 256) || !validText(credential, 1024) ||
        !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 300 ||
        !Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(expiresAt * 1000) ||
        lifetimeMs <= 16_000 + elapsedMs || lifetimeMs > ttl * 1000 + 1000 ||
        !Array.isArray(iceServers) || iceServers.length < 1 || iceServers.length > 8) return null;

    const relays = [];
    for (const server of iceServers) {
        if (!server || typeof server !== 'object' || Array.isArray(server) ||
            Object.keys(server).some(key => !['urls', 'username', 'credential', 'credentialType', 'expiresAt'].includes(key))) return null;
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        if (!urls.length || urls.length > 8) return null;
        const parsed = urls.map(url => validText(url, 512) ? ICE_URI.exec(url) : null);
        if (parsed.some(uri => !uri || (uri[3] && (+uri[3] < 1 || +uri[3] > 65535)))) return null;

        // The core already supplies its own STUN. Never use a STUN URL from the issuer.
        if (parsed.every(uri => /^stun/i.test(uri[1]))) {
            if (Object.keys(server).length !== 1) return null;
            continue;
        }
        if (!parsed.every(uri => /^turn/i.test(uri[1]) && uri[2].toLowerCase() === 'turn.erlin.do' &&
            !(uri[1].toLowerCase() === 'turns' && uri[4]?.toLowerCase() === 'udp')) ||
            server.username !== username || server.credential !== credential ||
            ('expiresAt' in server && server.expiresAt !== expiresAt) ||
            ('credentialType' in server && server.credentialType !== 'password')) return null;

        relays.push({ urls: Array.isArray(server.urls) ? urls : urls[0], username, credential });
    }
    return relays.length ? relays : null;
}

async function readBody(response, stillCurrent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let source = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (!stillCurrent()) return null;
            if (done) return JSON.parse(source + decoder.decode());
            bytes += value.byteLength;
            if (bytes > 32 * 1024) return null;
            source += decoder.decode(value, { stream: true });
        }
    } finally {
        void reader.cancel().catch(() => {});
    }
}

async function fetchRelays(root, user, stillCurrent, signal) {
    const token = await user.getIdToken();
    if (!validText(token, 16384) || !stillCurrent()) return null;
    const started = performance.now();
    const response = await root.fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal
    });
    if (!stillCurrent() || !response.ok || response.redirected ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) return null;
    const body = await readBody(response, stillCurrent);
    return stillCurrent() ? parseLease(body, response.headers.get('Date'), performance.now() - started) : null;
}

async function withRelays(root, user, sessionStillEligible, options, defaults) {
    const controller = new AbortController();
    const deadlineAt = performance.now() + TIMEOUT_MS;
    const stillCurrent = () => !controller.signal.aborted && performance.now() < deadlineAt && sessionStillEligible();
    let timeout;
    try {
        const deadline = new Promise(resolve => {
            timeout = setTimeout(() => {
                controller.abort();
                resolve(null);
            }, TIMEOUT_MS);
        });
        const relays = await Promise.race([fetchRelays(root, user, stillCurrent, controller.signal), deadline]);
        return relays && stillCurrent() ? { ...options, iceServers: [...defaults, ...relays] } : options;
    } catch {
        // TURN acquisition is optional; never expose tokens or issuer error data.
        return options;
    } finally {
        clearTimeout(timeout);
        controller.abort();
    }
}

function isProductionEntry(root, full) {
    if (root.top !== root || root.SaPublicTurnPreview !== undefined ||
        root.SaPublicTurnPreviewStatus?.state === 'active') return false;
    const { origin, pathname } = root.location ?? {};
    if (origin === CUSTOM_ORIGIN) return pathname === '/' || pathname === '/index.html';
    // GitHub Pages shares this origin with other projects.
    return full && origin === PAGES_ORIGIN &&
        (pathname === PAGES_ENTRY || pathname === PAGES_ENTRY + 'index.html');
}

export function installSaProductionTurn(root, auth) {
    const marker = root.document?.querySelector('meta[name="sa-production-turn"]');
    const full = marker?.content === 'full';
    if ((!full && marker?.content !== 'pilot') || !isProductionEntry(root, full)) return;
    const pilotUid = full ? null : marker.getAttribute('data-pilot-uid');
    if (!full && (!validText(pilotUid, 128) || /[^a-zA-Z0-9_-]/.test(pilotUid))) return;

    const core = root.SaMiniP2P;
    if (!core || typeof core.createRtcSession !== 'function' || !Array.isArray(core.ICE_SERVERS) ||
        typeof root.fetch !== 'function' || typeof AbortController !== 'function' || installed.has(core)) return;

    const create = core.createRtcSession;
    core.createRtcSession = function (options) {
        const user = auth?.currentUser;
        const uid = user?.uid;
        if (!options || 'iceServers' in options || 'iceTransportPolicy' in options ||
            typeof uid !== 'string' || !uid || (!full && uid !== pilotUid) ||
            user.isAnonymous !== false || typeof user.getIdToken !== 'function' ||
            !isProductionEntry(root, full)) return create.call(this, options);
        const sessionStillEligible = () => auth.currentUser === user && user.uid === uid &&
            user.isAnonymous === false && isProductionEntry(root, full);
        return withRelays(root, user, sessionStillEligible, options, core.ICE_SERVERS).then(config => {
            // Re-check before handing an optional lease across the core boundary.
            return create.call(this, sessionStillEligible() ? config : options);
        });
    };
    installed.add(core);
}
