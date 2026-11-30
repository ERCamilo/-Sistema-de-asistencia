import { readFileSync } from 'node:fs';
import { ReadableStream } from 'node:stream/web';
import { TextDecoder, TextEncoder } from 'node:util';
import { installSaProductionTurn } from '../modules/features/p2p/SaProductionTurn.js';

const origin = 'https://asistencia.erlin.do';
const testerUid = 'synthetic-pilot-account';
const endpoint = 'https://turn-api.erlin.do/turn-creds';
const relayUrls = ['turn:turn.erlin.do:3478?transport=udp', 'turns:turn.erlin.do:5349?transport=tcp'];
const lease = (date = new Date().toUTCString()) => ({
    username: 'lease-user',
    credential: 'lease-password',
    ttl: 300,
    expiresAt: Date.parse(date) / 1000 + 300,
    iceServers: [
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: relayUrls, username: 'lease-user', credential: 'lease-password', expiresAt: Date.parse(date) / 1000 + 300 }
    ]
});

function setup({ pageOrigin = origin, marker = 'pilot', pilotUid = testerUid, preview, previewStatus } = {}) {
    const original = jest.fn(() => 'session');
    const core = { createRtcSession: original, ICE_SERVERS: [{ urls: 'stun:stun.cloudflare.com:3478' }] };
    const auth = { currentUser: { uid: testerUid, isAnonymous: false, getIdToken: jest.fn().mockResolvedValue('firebase-token') } };
    const fetcher = jest.fn();
    const root = {
        location: { origin: pageOrigin },
        document: { querySelector: jest.fn(() => marker === null ? null : {
            content: marker,
            getAttribute: name => name === 'data-pilot-uid' ? pilotUid : null
        }) },
        SaMiniP2P: core,
        SaPublicTurnPreview: preview,
        SaPublicTurnPreviewStatus: previewStatus,
        fetch: fetcher
    };
    installSaProductionTurn(root, auth);
    return { core, auth, original, fetcher, root };
}

beforeAll(() => { global.TextDecoder = TextDecoder; });
afterAll(() => { delete global.TextDecoder; });

function response(content, { headers, status = 200 }) {
    return {
        ok: status >= 200 && status < 300,
        headers: { get: name => headers[Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase())] ?? null },
        body: typeof content === 'string' ? new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(content));
                controller.close();
            }
        }) : content
    };
}

function respond(fetcher, mutate = value => value, init = {}) {
    const date = new Date().toUTCString();
    fetcher.mockImplementation(async () => response(JSON.stringify(mutate(lease(date))), {
        headers: { Date: date, 'Content-Type': 'application/json', ...init.headers }, status: init.status
    }));
}

test.each([
    { marker: 'off' }, { marker: 'on' }, { marker: 'PILOT' }, { marker: null },
    { pilotUid: null }, { pilotUid: '' }, { pilotUid: ' synthetic-pilot-account' },
    { pilotUid: 'synthetic-pilot-account\n' }, { pilotUid: 'a,b' }, { pilotUid: 'a'.repeat(129) },
    { pageOrigin: 'https://ercamilo.github.io' },
    { pageOrigin: 'https://sa-mini-review-20261016.sa-sistema-asistencia-preview.pages.dev' },
    { pageOrigin: 'https://localhost' }, { pageOrigin: 'http://asistencia.erlin.do' },
    { pageOrigin: 'https://asistencia.erlin.do:8443' }, { pageOrigin: 'https://asistencia.erlin.do.example.com' },
    { preview: { enabled: true } }, { previewStatus: { state: 'active' } }
])('never wraps or fetches for %o', config => {
    const { core, original, auth, fetcher } = setup(config);
    expect(core.createRtcSession).toBe(original);
    expect(auth.currentUser.getIdToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
});

test.each([
    ['guest', () => null],
    ['anonymous', user => ({ ...user, isAnonymous: true })],
    ['unknown anonymous state', user => ({ ...user, isAnonymous: undefined })],
    ['another account', user => ({ ...user, uid: 'synthetic-other-account' })],
    ['different UID case', user => ({ ...user, uid: testerUid.toUpperCase() })]
])('preserves immediate direct sessions for %s', (_label, currentUser) => {
    const { core, auth, original, fetcher } = setup();
    const user = auth.currentUser;
    auth.currentUser = currentUser(user);
    const options = { initiator: true };
    expect(core.createRtcSession(options)).toBe('session');
    expect(original.mock.calls[0][0]).toBe(options);
    expect(user.getIdToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
});

test.each([{ iceServers: [] }, { iceServers: undefined }, { iceTransportPolicy: 'relay' }])('preserves explicit caller ICE: %o', options => {
    const { core, original, auth, fetcher } = setup();
    expect(core.createRtcSession(options)).toBe('session');
    expect(original.mock.calls[0][0]).toBe(options);
    expect(auth.currentUser.getIdToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
});

test('only appends credentialed relay ICE to the core STUN config without changing signaling or policy', async () => {
    const { core, original, auth, fetcher, root } = setup();
    installSaProductionTurn(root, auth);
    respond(fetcher);
    const options = Object.freeze({ signaling: {}, initiator: false, onChannel: jest.fn() });
    await expect(core.createRtcSession(options)).resolves.toBe('session');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: '{"idToken":"firebase-token"}', cache: 'no-store', credentials: 'omit',
        redirect: 'error', signal: expect.any(AbortSignal)
    });
    expect(original.mock.contexts[0]).toBe(core);
    expect(original).toHaveBeenCalledWith({
        ...options,
        iceServers: [
            { urls: 'stun:stun.cloudflare.com:3478' },
            { urls: relayUrls, username: 'lease-user', credential: 'lease-password' }
        ]
    });
    expect(core.ICE_SERVERS).toEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
});

test.each([
    ['HTTP', value => value, { status: 401 }],
    ['missing issuer Date', value => value, { headers: { Date: '' } }],
    ['non-JSON content', value => value, { headers: { 'Content-Type': 'text/html' } }],
    ['invalid ICE body', value => ({ ...value, iceServers: [] })],
    ['expiration in milliseconds', value => ({ ...value, expiresAt: value.expiresAt * 1000 })],
    ['inconsistent TTL', value => ({ ...value, ttl: 50 })],
    ['nearly expired', value => ({ ...value, expiresAt: value.expiresAt - 295 })],
    ['inconsistent ICE expiry', value => { value.iceServers[1].expiresAt--; return value; }],
    ['foreign host', value => { value.iceServers[1].urls = 'turn:turn.erlin.do.example.com:3478'; return value; }],
    ['UDP TLS transport', value => { value.iceServers[1].urls = 'turns:turn.erlin.do:5349?transport=udp'; return value; }],
    ['bad port', value => { value.iceServers[1].urls = 'turn:turn.erlin.do:65536'; return value; }],
    ['credentials mismatch', value => { value.iceServers[1].credential = 'wrong'; return value; }],
    ['overlarge response', value => ({ ...value, padding: 'x'.repeat(33 * 1024) })]
])('uses unchanged direct options on %s', async (_label, mutate, init = undefined) => {
    const { core, original, fetcher } = setup();
    respond(fetcher, mutate, init);
    const options = { signaling: {} };
    await expect(core.createRtcSession(options)).resolves.toBe('session');
    expect(original.mock.calls[0][0]).toBe(options);
    expect(fetcher).toHaveBeenCalledTimes(1);
});

test.each(['auth', 'network', 'abort', 'invalid JSON', 'redirect'])('falls back once on %s failure', async failure => {
    const { core, original, auth, fetcher } = setup();
    if (failure === 'auth') auth.currentUser.getIdToken.mockRejectedValue(new Error('auth'));
    if (failure === 'network') fetcher.mockRejectedValue(new TypeError('network'));
    if (failure === 'abort') fetcher.mockRejectedValue(new DOMException('aborted', 'AbortError'));
    if (failure === 'invalid JSON') fetcher.mockResolvedValue(response('{', {
        headers: { Date: new Date().toUTCString(), 'Content-Type': 'application/json' }
    }));
    if (failure === 'redirect') fetcher.mockResolvedValue({ ok: true, redirected: true });
    const options = {};
    await expect(core.createRtcSession(options)).resolves.toBe('session');
    expect(original.mock.calls[0][0]).toBe(options);
    expect(fetcher).toHaveBeenCalledTimes(failure === 'auth' ? 0 : 1);
});

test.each([
    ['token', () => null],
    ['token', user => ({ ...user, uid: 'synthetic-other-account' })],
    ['token', user => ({ ...user })],
    ['request', user => ({ ...user })],
    ['body', user => ({ ...user })]
])('rejects old identity after %s (case %#)', async (boundary, currentUser) => {
    const { core, original, auth, fetcher } = setup();
    const options = {};
    const switchUser = () => { auth.currentUser = currentUser(auth.currentUser); };
    respond(fetcher);
    if (boundary === 'token') auth.currentUser.getIdToken.mockImplementation(async () => {
        switchUser();
        return 'old-token';
    });
    if (boundary === 'request') fetcher.mockImplementation(async () => {
        switchUser();
        return response(JSON.stringify(lease()), { headers: { Date: new Date().toUTCString(), 'Content-Type': 'application/json' } });
    });
    if (boundary === 'body') fetcher.mockImplementation(async () => {
        const date = new Date().toUTCString();
        return response(new ReadableStream({
            pull(controller) {
                switchUser();
                controller.enqueue(new TextEncoder().encode(JSON.stringify(lease(date))));
                controller.close();
            }
        }), { headers: { Date: date, 'Content-Type': 'application/json' } });
    });
    await expect(core.createRtcSession(options)).resolves.toBe('session');
    expect(original.mock.calls[0][0]).toBe(options);
    expect(fetcher).toHaveBeenCalledTimes(boundary === 'token' ? 0 : 1);
});

test.each(['token', 'request', 'body'])('one shared deadline for stalled %s; no late POST or second session', async boundary => {
    jest.useFakeTimers();
    try {
        const { core, original, auth, fetcher } = setup();
        let finish;
        const stalled = new Promise(resolve => { finish = resolve; });
        if (boundary === 'token') auth.currentUser.getIdToken.mockReturnValue(stalled);
        if (boundary === 'request') fetcher.mockReturnValue(stalled);
        if (boundary === 'body') fetcher.mockResolvedValue(response(new ReadableStream({
            async pull(controller) { await stalled; controller.close(); }
        }), { headers: { Date: new Date().toUTCString(), 'Content-Type': 'application/json' } }));
        const options = {};
        const session = core.createRtcSession(options);
        await jest.advanceTimersByTimeAsync(1999);
        expect(original).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        await expect(session).resolves.toBe('session');
        expect(original.mock.calls[0][0]).toBe(options);
        finish('late');
        await jest.advanceTimersByTimeAsync(0);
        expect(original).toHaveBeenCalledTimes(1);
        expect(fetcher).toHaveBeenCalledTimes(boundary === 'token' ? 0 : 1);
        if (boundary !== 'token') expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    } finally {
        jest.useRealTimers();
    }
});

test('the shipping entry loads the profile with the canonical auth but its sole marker is off', () => {
    const html = readFileSync('index.html', 'utf8');
    const app = readFileSync('js/app.js', 'utf8');
    expect(html.match(/<meta\b[^>]*name="sa-production-turn"[^>]*>/g))
        .toEqual(['<meta name="sa-production-turn" content="off">']);
    expect(html.indexOf('src="js/p2p/P2PCore.js"')).toBeLessThan(html.indexOf('src="js/app.js"'));
    expect(app).toMatch(/import \{ auth, .* \} from '\.\/modules\/data\/firebase\.js'/);
    expect(app).toContain('installSaProductionTurn(window, auth)');
});
