import fs from 'node:fs';
import { createAttendanceSubscription } from '../modules/services/AttendanceSubscription.js';
import { createAttendanceRangeLoader } from '../modules/services/AttendanceRangeLoader.js';

const dates = { startDate: '2026-12-01', endDate: '2026-12-31' };
const mustCover = { startDate: '2026-12-09', endDate: '2026-12-10' };
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

function setup() {
    let identity = 'A:0';
    const cancel = jest.fn();
    const subscribe = jest.fn(() => cancel);
    const subscription = createAttendanceSubscription({ subscribe, context: () => identity });
    const delivery = deferred();
    const modified = jest.fn();
    const start = (overrides = {}) => subscription.start({
        ...dates, onInitialLoad: () => delivery.promise, onModified: modified, ...overrides
    });
    return { subscribe, subscription, cancel, delivery, modified, start,
        replaceContext: next => { identity = next; }, callbacks: () => subscribe.mock.calls.at(-1)[0] };
}

test('asking for an identical range preserves its live listener and waits for applied server data', async () => {
    const x = setup();
    x.start();
    const apply = x.callbacks().onInitialLoad({});
    x.start();
    expect(x.subscribe).toHaveBeenCalledTimes(1);
    expect(x.cancel).not.toHaveBeenCalled();
    expect(x.subscription.covers(mustCover)).toBe(false);
    x.delivery.resolve(true);
    await apply;
    expect(x.subscription.covers(mustCover)).toBe(true);
    x.start();
    x.callbacks().onModified('2026-12-09', {});
    expect(x.modified).toHaveBeenCalledTimes(1);
});

test('failed initial load remains unavailable and a listener error allows a retry', async () => {
    const x = setup();
    const onError = jest.fn();
    x.start({ onError });
    x.callbacks().onError(new Error('unavailable'));
    expect(x.subscription.covers(mustCover)).toBe(false);
    expect(x.cancel).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    x.start();
    expect(x.subscribe).toHaveBeenCalledTimes(2);
});

test('a refused initial response can be retried for the same range against a stable server', async () => {
    const x = setup();
    x.start({ onInitialLoad: async () => false });
    expect(await x.callbacks().onInitialLoad({})).toBe(false);
    expect(x.cancel).toHaveBeenCalledTimes(1);
    expect(x.subscription.covers(mustCover)).toBe(false);
    x.start({ onInitialLoad: async () => true });
    expect(x.subscribe).toHaveBeenCalledTimes(2);
    expect(await x.callbacks().onInitialLoad({})).toBe(true);
    expect(x.subscription.covers(mustCover)).toBe(true);
});

test.each(['different account', 'replaced dataset'])('drops callbacks from a %s', async context => {
    const x = setup();
    x.start();
    const old = x.callbacks();
    const apply = old.onInitialLoad({});
    x.replaceContext(context);
    x.start();
    old.onModified('2026-12-09', {});
    x.delivery.resolve(true);
    await apply;
    expect(x.modified).not.toHaveBeenCalled();
    expect(x.subscription.covers(mustCover)).toBe(false);
    expect(x.cancel).toHaveBeenCalledTimes(1);
});

const source = fs.readFileSync('js/modules/services/FirebaseService.js', 'utf8');
function wireFirebase({ read = jest.fn() } = {}) {
    const methods = source.slice(source.indexOf('    subscribeToAttendanceZonal('), source.indexOf('    /**\n     * Recupera el estado actual'));
    const range = source.slice(source.indexOf('    async getAttendanceRange('), source.indexOf('    /** Recupera TODOS'));
    const onSnapshot = jest.fn(() => jest.fn());
    const auth = { currentUser: { uid: 'A' } };
    const deps = { auth, db: {}, collection: jest.fn(), query: jest.fn(), where: jest.fn(), documentId: jest.fn(),
        onSnapshot, getDocs: read, _captureAuthIdentity: () => auth.currentUser.uid,
        _isCapturedAuthCurrent: id => auth.currentUser.uid === id, getDeviceId: () => 'this-device',
        readZonalAttendance: doc => doc.data().records || {} };
    const service = new Function(...Object.keys(deps), 'return {' + methods + ',' + range + '};')(...Object.values(deps));
    return { service, onSnapshot, auth };
}
const snapshot = fromCache => ({ metadata: { fromCache, hasPendingWrites: false }, forEach() {}, docChanges: () => [] });

test('Firebase initial listener ignores cache coverage and accepts a confirmed empty snapshot', async () => {
    const { service, onSnapshot } = wireFirebase();
    const onInitialLoad = jest.fn();
    service.subscribeToAttendanceZonal({ ...dates, onInitialLoad });
    const [, options, deliver] = onSnapshot.mock.calls[0];
    expect(options).toEqual({ includeMetadataChanges: true });
    deliver(snapshot(true));
    await Promise.resolve();
    expect(onInitialLoad).not.toHaveBeenCalled();
    deliver(snapshot(false));
    await Promise.resolve();
    expect(onInitialLoad).toHaveBeenCalledWith({});
});

function zonalSnapshot({ pending = false, docs = [], changes = [] } = {}) {
    return { metadata: { fromCache: false, hasPendingWrites: pending },
        forEach: fn => docs.forEach(fn), docChanges: () => changes };
}

test.each(['remote-device', 'this-device'])('replays a skipped change from confirmed contents (%s)', async deviceId => {
    const { service, onSnapshot } = wireFirebase();
    const initial = deferred();
    const onModified = jest.fn();
    service.subscribeToAttendanceZonal({ ...dates, onInitialLoad: () => initial.promise, onModified });
    const deliver = onSnapshot.mock.calls[0][2];
    deliver(zonalSnapshot());
    const date = '2026-12-12';
    const unconfirmed = { id: date, data: () => ({ deviceId, records: { e: { hoursWorked: 8 } } }) };
    const confirmed = { id: date, data: () => ({ deviceId, records: { e: { hoursWorked: 10, notes: 'Histórica' } } }) };
    deliver(zonalSnapshot({ pending: true, docs: [unconfirmed], changes: [{ type: 'added', doc: unconfirmed }] }));
    expect(onModified).not.toHaveBeenCalled();
    deliver(zonalSnapshot({ docs: [confirmed] }));
    initial.resolve(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onModified).toHaveBeenCalledTimes(1);
    expect(onModified).toHaveBeenCalledWith(date, { e: { hoursWorked: 10, notes: 'Histórica' } });
    deliver(zonalSnapshot({ docs: [confirmed] }));
    expect(onModified).toHaveBeenCalledTimes(1);
});

test('a deferred removal is only delivered after the confirmed snapshot', () => {
    const { service, onSnapshot } = wireFirebase();
    const onRemoved = jest.fn();
    service.subscribeToAttendanceZonal({ ...dates, onRemoved });
    const deliver = onSnapshot.mock.calls[0][2];
    const doc = { id: '2026-12-12', data: () => ({ deviceId: 'remote-device' }) };
    deliver(zonalSnapshot({ pending: true, changes: [{ type: 'removed', doc }] }));
    expect(onRemoved).not.toHaveBeenCalled();
    deliver(zonalSnapshot());
    expect(onRemoved).toHaveBeenCalledWith(doc.id);
});

test('a bounded Firebase read rejects partial cached results and stale sessions', async () => {
    const first = deferred();
    const read = jest.fn().mockResolvedValueOnce(snapshot(true)).mockReturnValueOnce(first.promise);
    const { service, auth } = wireFirebase({ read });
    const args = [dates.startDate, dates.endDate, { requireComplete: true }];
    await expect(service.getAttendanceRange(...args)).rejects.toThrow('no confirmó');
    const pending = service.getAttendanceRange(...args);
    auth.currentUser = { uid: 'B' };
    first.resolve(snapshot(false));
    await expect(pending).rejects.toThrow('sesión de asistencia cambió');
});

test('a strict navigation read does not reuse a partial read or apply a stale result', async () => {
    const late = deferred();
    let current = true;
    const write = jest.fn();
    const fetchRange = jest.fn().mockReturnValueOnce(late.promise).mockRejectedValueOnce(new Error('sin servidor'));
    const loader = createAttendanceRangeLoader({
        fetchRange, readAttendance: () => ({}), writeAttendance: write, persistRecords: jest.fn(),
        isCurrent: () => current
    });
    const optional = loader.ensureRange(dates.startDate, dates.endDate);
    await expect(loader.ensureRange(dates.startDate, dates.endDate, { requireComplete: true })).rejects.toThrow('sin servidor');
    current = false;
    late.resolve({});
    await expect(optional).rejects.toThrow('contexto del rango');
    expect(write).not.toHaveBeenCalled();
});


test('full remote history rejects tentative writes and accepts a confirmed empty snapshot', async () => {
    const pending = { ...snapshot(false), metadata: { fromCache: false, hasPendingWrites: true } };
    const read = jest.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(snapshot(false));
    const { service } = wireFirebase({ read });
    const options = { requireComplete: true };
    await expect(service.getAttendanceRange(null, null, options)).rejects.toThrow('no confirmó');
    await expect(service.getAttendanceRange(null, null, options)).resolves.toEqual({});
});
