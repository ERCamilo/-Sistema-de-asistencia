import { fixture } from '../../scripts/fixtures/payroll-storage-audit-fixture.js';
import { LOCAL_BUNDLE_POOL, packLocalPayrollBundle, unpackLocalPayrollBundle } from 'actual/services/LocalPayrollBundleCodec.js';

if (!globalThis.TextEncoder) globalThis.TextEncoder = require('node:util').TextEncoder;
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const options = { enabled: true, ownerUid: 'synthetic-owner' };
const raw = (legacy = true) => {
    const data = fixture('synthetic-A', 1, legacy);
    return { kind: 'payrollClosureBundle', key: 'synthetic-key', closureId: data.closure.id,
        ownerUid: options.ownerUid, projectId: 'synthetic-A', status: 'pending',
        revision: 'r1', ts: 123, schemaVersion: 4, ...data };
};

test.each([true, false])('real synthetic bundle exact roundtrip (legacy %s)', legacy => {
    const original = raw(legacy);
    const encoded = packLocalPayrollBundle(original, options);
    expect(encoded[LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(bytes(encoded)).toBeLessThan(bytes(original));
    expect(encoded).toMatchObject({
        key: original.key, ownerUid: original.ownerUid, status: 'pending', kind: original.kind,
        schemaVersion: original.schemaVersion, projectId: original.projectId, revision: original.revision
    });
    expect(encoded.closure.projectId).toBe(original.closure.projectId);
    expect(encoded.employees.map(e => e.id)).toEqual(original.employees.map(e => e.id));
    expect(unpackLocalPayrollBundle(encoded)).toEqual(original);
    expect(JSON.stringify(unpackLocalPayrollBundle(encoded))).toBe(JSON.stringify(original));
    expect(packLocalPayrollBundle(encoded, options)).toEqual(encoded);
    expect(packLocalPayrollBundle(encoded, { enabled: false })).toEqual(original);
    expect(original[LOCAL_BUNDLE_POOL]).toBeUndefined();
    console.info('SA527_BUNDLE', JSON.stringify({ legacy, before: bytes(original), after: bytes(encoded) }));
});

test.each([
    ['disabled', {}, x => x],
    ['different owner', options, x => ({ ...x, ownerUid: 'another' })],
    ['unknown project', options, x => ({ ...x, projectId: undefined })],
    ['legacy missing revision', options, x => ({ ...x, revision: undefined })],
    ['mixed projects', options, x => ({ ...x, employees: [ ...x.employees, { id: 'other', projectId: 'other' } ] })],
    ['different kind', options, x => ({ ...x, kind: 'entities' })],
    ['undefined payload value', options, x => ({ ...x, closure: { ...x.closure, extra: undefined } })],
    ['BigInt payload value', options, x => ({ ...x, closure: { ...x.closure, extra: 1n } })],
    ['date', options, x => ({ ...x, closure: { ...x.closure, extra: new Date(1000) } })],
    ['NaN', options, x => ({ ...x, closure: { ...x.closure, extra: NaN } })],
    ['sparse array', options, x => ({ ...x, closure: { ...x.closure, extra: [ , 'a'] } })]
])('preserves raw row without loss: %s', (_, cfg, alter) => {
    const original = alter(raw());
    expect(packLocalPayrollBundle(original, cfg)).toBe(original);
});

test.each([
    ['missing pool', x => delete x[LOCAL_BUNDLE_POOL]],
    ['missing entry', x => x[LOCAL_BUNDLE_POOL].fingerprints.pop()],
    ['wrong ref index', x => x.employees[3].loans[0].payments[0].payrollPreviewFingerprint.$saFingerprintRef = 99],
    ['altered checksum', x => x[LOCAL_BUNDLE_POOL].checksum = '00000000'],
    ['unknown format', x => x[LOCAL_BUNDLE_POOL].saBackupEncoding = 'future'],
    ['modified financial value', x => x.employees[0].loans[0].payments[0].amount = 200],
    ['mixed kind', x => x.kind = 'entities'],
    ['wrong owner', x => x.ownerUid = 'different'],
    ['wrong project', x => x.projectId = 'different'],
    ['wrong closure id', x => x.closureId = 'different'],
    ['wrong schema version', x => x.schemaVersion = 3]
])('fails closed: %s', (_, alter) => {
    const encoded = packLocalPayrollBundle(raw(), options); alter(encoded);
    expect(() => unpackLocalPayrollBundle(encoded)).toThrow(/dañado/);
});

test('routing metadata advances via canonical mutation and re-encoding, preserving financial payload', () => {
    const encoded = packLocalPayrollBundle(raw(), options);
    const updated = { ...unpackLocalPayrollBundle(encoded), status: 'dead', attempts: 5, retryAt: null };
    const repacked = packLocalPayrollBundle(updated, options);
    expect(repacked[LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(unpackLocalPayrollBundle(repacked)).toEqual({ ...raw(), status: 'dead', attempts: 5, retryAt: null });
});

test('nonstandard Array serialization cannot silently change employee counts or payments', () => {
    class HostileArray extends Array {
        toJSON() { return this.slice(0, 1).map(e => ({ ...e, loans: e.loans.map(l => ({
            ...l, payments: l.payments.map(p => ({ ...p, amount: 999 }))
        })) })); }
    }
    const original = raw();
    original.employees = HostileArray.from(original.employees);
    const candidate = packLocalPayrollBundle(original, options);
    expect(candidate).toBe(original);
    expect(candidate.employees).toHaveLength(44);
    expect(candidate.employees[0].loans[0].payments[0].amount).toBe(100);
});

test('reserved ref in unencoded metadata must not reach logical row', () => {
    const encoded = packLocalPayrollBundle(raw(), options);
    encoded.extra = { $saFingerprintRef: 0 };
    expect(() => unpackLocalPayrollBundle(encoded)).toThrow(/dañado/);
});

test.each([
    ['deleted revision', x => delete x.revision],
    ['modified revision', x => x.revision = 'different'],
    ['modified key', x => x.key = 'different'],
    ['modified timestamp', x => x.ts = 999],
    ['modified status', x => x.status = 'dead']
])('packed routing identity rejects corruption: %s', (_, alter) => {
    const encoded = packLocalPayrollBundle(raw(), options);
    alter(encoded);
    expect(() => unpackLocalPayrollBundle(encoded)).toThrow(/dañado/);
});

test('nonenumerable Error.cause cannot smuggle a ref in extra row metadata', () => {
    const encoded = packLocalPayrollBundle(raw(), options);
    encoded.extra = new Error('synthetic', { cause: { $saFingerprintRef: 0 } });
    expect(() => unpackLocalPayrollBundle(encoded)).toThrow(/dañado/);
});

test('scanning raw values does not invoke accessors or convert unsupported objects', () => {
    const row = raw();
    const getter = jest.fn(() => ({ $saFingerprintRef: 0 }));
    Object.defineProperty(row.closure, 'unknownGetter', { enumerable: true, get: getter });
    expect(packLocalPayrollBundle(row, options)).toBe(row);
    expect(getter).not.toHaveBeenCalled();
});

test('lab-only size threshold skips small packages without changing exact data or default', () => {
    const legacy = raw(true), current = raw(false);
    const fiveHundredKiB = 512 * 1024;
    expect(packLocalPayrollBundle(current, { ...options, minimumPayloadBytes: fiveHundredKiB })).toBe(current);
    const packed = packLocalPayrollBundle(legacy, { ...options, minimumPayloadBytes: fiveHundredKiB });
    expect(packed[LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(unpackLocalPayrollBundle(packed)).toEqual(legacy);
    expect(packLocalPayrollBundle(legacy, { ...options, minimumPayloadBytes: 1024 * 1024 })).toBe(legacy);
    expect(packLocalPayrollBundle(legacy, { ...options, minimumPayloadBytes: NaN })).toBe(legacy);
    expect(packLocalPayrollBundle(legacy, options)[LOCAL_BUNDLE_POOL]).toBeDefined();
});
