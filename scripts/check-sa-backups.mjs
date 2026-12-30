import test from 'node:test';
import assert from 'node:assert/strict';
import { handleBackup } from '../supabase/functions/sa-backups/handler.mjs';
import { buildSync } from 'esbuild';
const bundle = buildSync({ entryPoints: ['js/modules/services/SupabaseBackupStore.js'], bundle: true, write: false, format: 'esm' });
const { createBackupStore } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const files = new Map();
const storage = {
    async upload(path, bytes, options) {
        assert.equal(options.upsert, false);
        assert.ok(!files.has(path));
        files.set(path, new Blob([bytes]));
        return { error: null };
    },
    async list(uid, { offset, limit }) {
        return { data: [...files.keys()].filter(key => key.startsWith(uid + '/')).slice(offset, offset + limit)
            .map(key => ({ name: key.split('/')[1], metadata: { size: files.get(key).size } })) };
    },
    async download(path) { return { data: files.get(path), error: !files.has(path) }; }
};
const transport = (url, init) => handleBackup(new Request(url, init), storage, token => token === 'bad' ? null : token);
const client = (id, current = () => true) => createBackupStore({ current, transport, user: { getIdToken: async () => id } });
const blob = new Blob([JSON.stringify({ exportDate: new Date().toISOString(), data: {
    employees: [{ name: 'Ficticio ñ', loans: [{ principal: 100 }] }], leaders: [], positions: [], settings: {},
    attendance: {}, projects: [{ id: 'A' }, { id: 'B' }], payrollClosures: [], pettyCash: { movements: [] }
} }, null, 2)], { type: 'application/json' });

test('exact bytes across storage, account isolation, corruption detection', async () => {
    const a = client('accountA');
    const { name } = await a.save(blob);
    assert.equal((await a.list()).items[0].name, name);
    assert.equal(await (await a.read(name)).text(), await blob.text());
    const b = client('accountB');
    assert.equal((await b.list()).items.length, 0);
    await assert.rejects(b.read(name));
    await assert.rejects(b.read('../accountA/' + name));
    files.set('accountA/' + name, new Blob(['{}']));
    await assert.rejects(a.read(name), /integridad/);
});
test('rejects unsigned, malformed, oversized or changed-account requests', async () => {
    await assert.rejects(client('bad').list(), /Google/);
    await assert.rejects(client('a').save(new Blob(['{}'])));
    await assert.rejects(client('a').save({ size: 33554433 }), /32 MiB/);
    let calls = 0;
    await assert.rejects(client('a', () => ++calls === 1).save(blob), /cuenta/);
    const req = new Request('https://test.invalid/?action=list', { method: 'POST' });
    assert.equal((await handleBackup(req, storage)).status, 401);
});
test('paged history and no overwrite', async () => {
    for (let i = 0; i < 21; i++) files.set('history/' + (1700000000000 + i) + '-' + '0'.repeat(64) + '.json', blob);
    const a = client('history');
    assert.equal((await a.list()).items.length, 20);
    assert.equal((await a.list()).more, true);
    assert.equal((await a.list(20)).items.length, 1);
});
