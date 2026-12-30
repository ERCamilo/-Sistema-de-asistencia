import { APP_CONFIG } from '../config/Config.js';

const filePattern = /^(\d{13})-([0-9a-f]{64})\.json$/;
const limit = 32 * 1024 * 1024;

async function verify(blob, name) {
    const match = filePattern.exec(name);
    if (!match || blob.size > limit) throw new Error('Archivo de respaldo inválido.');
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const digest = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
    if (digest !== match[2]) throw new Error('No se pudo verificar la integridad de la copia.');
}

// Storage contract: save(Blob), list(offset), read(name). No writes to live payroll data.
export function createBackupStore({ user, current, transport = globalThis.fetch }) {
    function check() {
        if (!current()) throw new Error('La cuenta cambió. Abre de nuevo tus copias.');
    }

    async function request(action, params, body) {
        check();
        const token = await user.getIdToken();
        check();
        if (!token) throw new Error('Inicia sesión con Google.');
        const url = new URL(APP_CONFIG.BACKUP_STORAGE_URL);
        url.search = new URLSearchParams({ action, ...params });
        const response = await transport(url, {
            method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body, signal: AbortSignal.timeout(90000)
        });
        check();
        if (response.status === 401) throw new Error('Inicia sesión con Google para acceder a tus copias.');
        if (response.status === 413) throw new Error('El archivo supera el límite remoto. Descárgalo localmente.');
        if (!response.ok) throw new Error('Supabase no confirmó la operación. Actualiza la lista antes de reintentar.');
        return response;
    }

    return {
        async save(blob) {
            if (!blob.size || blob.size > limit) throw new Error('Usa la descarga local para archivos de más de 32 MiB.');
            const receipt = await (await request('save', {}, blob)).json();
            await verify(blob, receipt.name);
            check();
            return receipt;
        },
        async list(offset = 0) {
            const page = await (await request('list', { offset })).json();
            check();
            return { more: page.more === true, items: page.items.map(item => {
                const match = filePattern.exec(item.name);
                if (!match) throw new Error('Nombre de respaldo inválido.');
                return { name: item.name, size: item.size, date: new Date(Number(match[1])) };
            }) };
        },
        async read(name) {
            if (!filePattern.test(name)) throw new Error('Nombre de respaldo inválido.');
            const blob = await (await request('read', { name })).blob();
            await verify(blob, name);
            check();
            return blob;
        }
    };
}
