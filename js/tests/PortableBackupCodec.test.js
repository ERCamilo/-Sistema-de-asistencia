import { gzipBytes, decodeBackupFileBytes } from '../modules/services/SnapshotCodec.js';
import { encodePortableBackup, decodePortableBackup, parsePortableBackup, PORTABLE_BACKUP_ENCODING } from '../modules/services/PortableBackupCodec.js';
import { createBackupBlob, formatUnifiedBackupFilename, buildUnifiedBackupSnapshot } from '../modules/services/UnifiedBackupBuilder.js';
import { LegacyMigrator } from '../modules/utils/LegacyMigrator.js';

beforeAll(() => {
    const web = require('node:stream/web');
    const util = require('node:util');
    globalThis.CompressionStream = web.CompressionStream;
    globalThis.DecompressionStream = web.DecompressionStream;
    globalThis.ReadableStream = web.ReadableStream;
    globalThis.TextEncoder = util.TextEncoder;
    globalThis.TextDecoder = util.TextDecoder;
    globalThis.Blob = require('node:buffer').Blob;
});

const A = JSON.stringify({ projectId: 'obra-A', rows: Array.from({ length: 1200 }, (_, i) => ({ id: 'ficha-' + i, hours: i % 9, amount: i * 887.2, text: 'José ñ 🧱 \\ ' + i })) });
const B = A.replace('obra-A', 'obra-B');
function sample() {
    return {
        version: '1.0.0', exportDate: '2026-12-26T00:00:00.000Z', companyName: 'Ficción',
        backupManifest: { mode: 'partial', counts: { employees: 2 }, warnings: ['petty-cash'] },
        data: {
            settings: { locale: 'es-DO' },
            employees: [{ id: 'E-1', loans: [{ payments: [{ payrollPreviewFingerprint: A, amount: 50 }, { payrollPreviewFingerprint: A, amount: 1 }] }] },
                { id: 'E-2', loans: [{ payments: [{ payrollPreviewFingerprint: B, payrollBatchSnapshot: { previewFingerprint: A }, note: 'abono' }, { payrollPreviewFingerprint: B }] }] }],
            payrollClosures: [{ id: 'C-1', fingerprint: A, recovery: { sourceFingerprint: B }, rows: [{ hours: 8, amount: 50 }] }],
            positions: [], attendance: { test: { hoursWorked: 0, note: A } },
            projects: [{ id: 'obra-A' }, { id: 'obra-B' }], projectBackup: { origin: { uid: 'fiction' } },
            unknown: JSON.parse('{"__proto__":{"preserve":true},"constructor":{"sample":1},"fingerprint":"short","nested":[1,null,"⚒"]}')
        },
        source: { nested: { arbitrary: 'metadata' } }
    };
}
const encoded = () => JSON.parse(encodePortableBackup(JSON.stringify(sample())));
const decode = x => decodePortableBackup(x);

describe('Portable lossless backup codec', () => {
    test('recovers all exact fields, including loan, batch, closure, recovery and metadata', () => {
        const data = sample();
        const text = JSON.stringify(data);
        const packed = encodePortableBackup(text);
        expect(packed.length).toBeLessThan(text.length * 0.65);
        const envelope = JSON.parse(packed);
        expect(envelope.saBackupEncoding).toBe(PORTABLE_BACKUP_ENCODING);
        expect(envelope.data).toBeUndefined();
        expect(envelope.fingerprints).toEqual([{ value: A, uses: 4 }, { value: B, uses: 3 }]);
        expect(JSON.stringify(parsePortableBackup(packed))).toBe(text);
        expect(Object.prototype.preserve).toBeUndefined();
        expect(envelope.payload.data.attendance.test.note).toBe(A);
        expect(data.data.employees[0].loans[0].payments[0].payrollPreviewFingerprint).toBe(A);
    });

    test('legacy values unchanged, unique and short values remain outside pool', () => {
        const old = { data: { employees: [{ fingerprint: A }], payrollClosures: [{ fingerprint: 'x' }, { fingerprint: 'x' }] }};
        expect(decode(old)).toBe(old);
        expect(parsePortableBackup(JSON.stringify(old))).toEqual(old);
        expect(encodePortableBackup(JSON.stringify(old))).toBeNull();
        expect(encodePortableBackup(JSON.stringify(sample()), { maxBytes: 1000 })).toBeNull();
    });

    test('old SA migrator cannot interpret compact envelope as a legacy backup', () => {
        const packed = encoded();
        expect(LegacyMigrator.needsMigration(packed)).toBe(false);
        // Old app rejects if !importedData.data after optional migration.
        expect(packed.data).toBeUndefined();
        expect(packed.employees).toBeUndefined();
        expect(packed.personal).toBeUndefined();
        expect(packed.asistencia).toBeUndefined();
    });

    test.each([
        ['unknown format', x => x.saBackupEncoding = 'v2'],
        ['missing entry', x => x.fingerprints.pop()],
        ['duplicate entry', x => x.fingerprints.push(x.fingerprints[0])],
        ['unreferenced entry', x => x.fingerprints.push({ value: A + 'extra', uses: 2 })],
        ['wrong use count', x => x.fingerprints[0].uses++],
        ['malformed ref', x => x.payload.data.payrollClosures[0].fingerprint.$saFingerprintRef = '0'],
        ['out of range ref', x => x.payload.data.payrollClosures[0].fingerprint.$saFingerprintRef = 999],
        ['negative ref', x => x.payload.data.payrollClosures[0].fingerprint.$saFingerprintRef = -1],
        ['mixed ref object', x => x.payload.data.payrollClosures[0].fingerprint.extra = true],
        ['ref in disallowed field', x => x.payload.companyName = { $saFingerprintRef: 0 }],
        ['removed ref', x => x.payload.data.payrollClosures[0].fingerprint = null],
        ['changed metadata', x => x.payload.backupManifest.mode = 'other!!'],
        ['same-byte-length changed fingerprint', x => x.fingerprints[0].value = x.fingerprints[0].value.replace('obra-A', 'obra-C')],
        ['same-length ref swap', x => {
            const a = x.payload.data.payrollClosures[0].fingerprint;
            const b = x.payload.data.payrollClosures[0].recovery.sourceFingerprint;
            x.payload.data.payrollClosures[0].fingerprint = b;
            x.payload.data.payrollClosures[0].recovery.sourceFingerprint = a;
        }],
        ['not a clear envelope', x => x.data = {}],
        ['wrong decoded size', x => x.decodedBytes--]
    ])('rejects corruption (%s)', (_, mutate) => {
        const x = encoded();
        mutate(x);
        expect(() => decode(x)).toThrow(/respaldo compacto|Formato de respaldo/i);
    });

    test('bounds expansion even if attacker lies about decodedBytes', () => {
        const x = encoded();
        const limit = x.decodedBytes - 1;
        expect(() => decodePortableBackup(x, { maxBytes: limit })).toThrow(/límite seguro/);
        x.decodedBytes = limit;
        expect(() => decodePortableBackup(x, { maxBytes: limit })).toThrow(/límite seguro/);
    });

    test('rejects reserved reference collision during encoding rather than losing metadata', () => {
        const x = sample();
        x.data.unknown.collision = { $saFingerprintRef: 0 };
        expect(() => encodePortableBackup(JSON.stringify(x))).toThrow(/referencias inválidas/);
    });

    test('unified export entrypoint roundtrip through actual binary GZIP and file decoder', async () => {
        const data = sample();
        const { exportData } = await buildUnifiedBackupSnapshot({
            state: data.data,
            readPayrollClosures: () => data.data.payrollClosures,
            attachProjectBackup: snapshot => { snapshot.data.projects = data.data.projects; snapshot.data.projectBackup = data.data.projectBackup; },
            exportedAt: data.exportDate
        });
        const result = await createBackupBlob(exportData, { compress: true, deduplicateFingerprints: true });
        expect(result.deduplicated).toBe(true);
        expect(result.compressed).toBe(true);
        expect(result.blob.type).toBe('application/gzip');
        const { text } = await decodeBackupFileBytes(await result.blob.arrayBuffer());
        expect(parsePortableBackup(text)).toEqual(exportData);
        expect(formatUnifiedBackupFilename({ compressed: result.compressed, deduplicated: result.deduplicated, mode: 'partial', exportedAt: data.exportDate })).toMatch(/-PARCIAL-COMPACTO\.json\.gz$/);
    });

    test('no opt-in, unavailable GZIP and plain JSON never emit incompatible envelope', async () => {
        const data = sample();
        for (const [options, compressed] of [
            [{ compress: true }, true],
            [{ compress: false, deduplicateFingerprints: true }, false],
            [{ compress: true, deduplicateFingerprints: true, codecSupportsGzip: () => false }, false]
        ]) {
            const out = await createBackupBlob(data, options);
            expect(out.deduplicated).toBe(false);
            expect(out.compressed).toBe(compressed);
            const { text } = await decodeBackupFileBytes(await out.blob.arrayBuffer());
            expect(JSON.parse(text)).toEqual(data);
        }
    });

    test('large synthetic repetitions across employees reduce GZIP even above sliding window', async () => {
        let seed = 1729;
        const values = Array.from({ length: 10 }, (_, i) => JSON.stringify({ i, row: Array.from({ length: 70000 }, () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return 'abcdefghijklmnopqrstuvwxyz0123456789'[(seed >>> 16) % 36];
        }).join('') }));
        const original = { data: { employees: Array.from({ length: 88 }, (_, i) => ({
            id: 'E' + i, loans: [{ payments: Array.from({ length: 3 }, (_, j) => ({ payrollPreviewFingerprint: values[(i * 3 + j) % values.length] })) }]
        })) }};
        const canonical = JSON.stringify(original);
        const packed = encodePortableBackup(canonical);
        expect(parsePortableBackup(packed)).toEqual(original);
        const [oldGz, newGz] = await Promise.all([gzipBytes(canonical), gzipBytes(packed)]);
        expect(packed.length / canonical.length).toBeLessThan(0.1);
        expect(newGz.length / oldGz.length).toBeLessThan(0.1);
    });
});
