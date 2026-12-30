// Never accept a user ID, project ID, destination bucket or storage path from the caller.
const filename = /^\d{13}-[a-f0-9]{64}\.json$/;
const limit = 32 * 1024 * 1024;
const firebaseKey = 'AIzaSyDF8sJaHAMx4mRqMWo_J6Cpd6_ZjIc4jYA';

async function identify(token) {
    const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + firebaseKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token })
    });
    if (!response.ok) return null;
    const user = (await response.json()).users?.[0];
    if (!user?.emailVerified || user.disabled || !user.providerUserInfo?.some(p => p.providerId === 'google.com')) return null;
    // Only inspect claims after Google has accepted this exact ID token for this project.
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    if (claims.sub !== user.localId || claims.aud !== 'phoenix-asistencia-ab641' ||
        claims.firebase?.sign_in_provider !== 'google.com' ||
        !(claims.auth_time >= Number(user.validSince || 0))) return null;
    return user.localId;
}

export async function handleBackup(req, storage, authenticate = identify) {
    const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff'
    };
    const json = (payload, status = 200) => Response.json(payload, { headers, status });
    if (req.method === 'OPTIONS') return new Response(null, { headers, status: 204 });
    if (req.method !== 'POST') return json({}, 405);
    try {
        const token = req.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
        const uid = token && await authenticate(token);
        if (!uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return json({}, 401);
        const params = new URL(req.url).searchParams;
        const action = params.get('action');
        if (action === 'list') {
            const offset = Number(params.get('offset') || 0);
            if (!Number.isSafeInteger(offset) || offset < 0) return json({}, 400);
            const { data, error } = await storage.list(uid, { limit: 21, offset, sortBy: { column: 'name', order: 'desc' } });
            if (error) return json({}, 502);
            return json({ more: data.length > 20, items: data.slice(0, 20).filter(x => filename.test(x.name))
                .map(x => ({ name: x.name, size: x.metadata?.size })) });
        }
        if (action === 'read') {
            const name = params.get('name');
            if (!filename.test(name)) return json({}, 400);
            const { data, error } = await storage.download(uid + '/' + name);
            if (error) return json({}, 404);
            return new Response(data, { headers: { ...headers, 'Content-Type': 'application/json' } });
        }
        if (action !== 'save') return json({}, 400);
        if (Number(req.headers.get('content-length')) > limit) return json({}, 413);
        if (req.headers.get('content-encoding') || req.headers.get('content-type') !== 'application/json') return json({}, 415);
        if (!req.body) return json({}, 400);
        const reader = req.body.getReader();
        const chunks = [];
        let length = 0;
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > limit) {
                await reader.cancel();
                return json({}, 413);
            }
            chunks.push(value);
        }
        const bytes = await new Blob(chunks).arrayBuffer();
        chunks.length = 0;
        let backup;
        try { backup = JSON.parse(new TextDecoder().decode(bytes)); } catch { return json({}, 400); }
        const d = backup?.data;
        if (!d?.settings || !d.attendance || !['employees','positions','leaders','payrollClosures']
            .every(k => Array.isArray(d[k])) || !Number.isFinite(Date.parse(backup.exportDate))) return json({}, 400);
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
        const name = Date.now() + '-' + digest + '.json';
        const { error } = await storage.upload(uid + '/' + name, bytes, {
            contentType: 'application/json', upsert: false, cacheControl: '0'
        });
        return error ? json({}, 502) : json({ name, size: length }, 201);
    } catch {
        return json({}, 503);
    }
}
