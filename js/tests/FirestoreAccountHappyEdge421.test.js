// Independent audit follow-up, based on 6ebac5c0.
// Contract proposals for ambiguous retention edges are explicit below.
// No production credentials, network, timers or business-state changes.
import { IDBFactory } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { createFirestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { instrumentFirestore } from '../modules/services/diagnostics/TrackedFirestore.js';

if (!globalThis.TextEncoder) globalThis.TextEncoder = TextEncoder;
if (!globalThis.structuredClone) globalThis.structuredClone = v => JSON.parse(JSON.stringify(v));

const DAY = 86400000;
const BASE = Date.UTC(2026, 11, 7, 12);
const ACCOUNT_DB = 'sa-firebase360-account-observations-v1';
const GENERAL_DB = 'sa-firebase360-diagnostics-v1';
const KEY = 'attendance|getDocs|server|direct';
const event = documents => ({ module: 'attendance', operation: 'getDocs', outcome: 'server', documents });
const count = (report, kind = 'current') => report[kind]?.[KEY]?.documents ?? 0;
const generalCount = report => report.sessions.reduce((total, row) => total + (row.counters[KEY]?.documents ?? 0), 0);

function fixture(idb, session, now) {
    const tracker = createFirestoreTracker({
        storage: () => idb, cryptoProvider: () => webcrypto,
        session, now, schedule: () => {}, channelFactory: () => null
    });
    let uid = null;
    return {
        tracker,
        login(value) { uid = value; tracker.setAuthenticatedAccount(value); },
        record(n) { tracker.record(event(n), tracker.captureAccountContext(uid)); },
        context() { return tracker.captureAccountContext(uid); },
        getUid() { return uid; }
    };
}

function blockedDatabase(idb, blocked) {
    return { open(name, ...args) {
        if (name === blocked) throw Error('fixture: database inaccessible');
        return idb.open(name, ...args);
    } };
}

describe('Happy path: account observation, retention and recovery', () => {
    test('HP01: calendar days 0 through 6 remain visible; day 7 expires only the oldest day, across accounts', async () => {
        let t = BASE;
        const idb = new IDBFactory(), a = fixture(idb, 'hp01-a', () => t);
        a.login('A'); a.record(3);
        a.login('B'); a.record(11); await a.tracker.flush();
        t += 6 * DAY;
        a.login('A'); a.record(5);
        expect(count(await a.tracker.accountReport())).toBe(8);
        a.login('B');
        expect(count(await a.tracker.accountReport())).toBe(11);
        t += DAY;
        a.login('A');
        const fresh = fixture(idb, 'hp01-reload', () => t);
        fresh.login('A');
        expect(count(await a.tracker.accountReport())).toBe(5);
        expect(count(await fresh.tracker.accountReport())).toBe(5);
        fresh.login('B');
        expect(count(await fresh.tracker.accountReport())).toBe(0);
    });

    test('HP02: SDK successful empty result is valid evidence, cache is not; failures and writes retain their contract', async () => {
        let t = BASE;
        const a = fixture(undefined, 'hp02', () => t);
        a.login('A');
        const ref = { path: 'users/A/attendance/fixture' };
        const cached = { size: 4, metadata: { fromCache: true } };
        const empty = { size: 0, metadata: { fromCache: false } };
        const error = Object.assign(Error('fixture offline'), { code: 'unavailable' });
        const sdk = {
            getDocs: jest.fn().mockResolvedValueOnce(cached).mockResolvedValueOnce(empty).mockRejectedValueOnce(error),
            setDoc: jest.fn().mockResolvedValue(undefined)
        };
        const api = instrumentFirestore(sdk, a.tracker, () => t, { getCurrentUid: a.getUid });
        expect(await api.getDocs(ref)).toBe(cached);
        expect(a.tracker.accountSnapshot().shadow.stage).toBe('unknown');
        t += 60000;
        expect(await api.getDocs(ref)).toBe(empty);
        const sample = a.tracker.accountSnapshot();
        expect(sample.anomalies.evidence.successfulBins).toBe(1);
        expect(sample.shadow.stage).toBe('normal');
        t += 60000;
        await expect(api.getDocs(ref)).rejects.toBe(error);
        const payload = { hours: 8 };
        await expect(api.setDoc(ref, payload)).resolves.toBeUndefined();
        expect(sdk.getDocs).toHaveBeenCalledTimes(3);
        expect(sdk.setDoc).toHaveBeenCalledWith(ref, payload);
        expect(a.tracker.accountSnapshot().shadow.enforced).toBe(false);
    });

    test('HP03: verified full wipe permits a fresh generation but rejects an old tab without BroadcastChannel', async () => {
        let t = BASE;
        const idb = new IDBFactory();
        const old = fixture(idb, 'hp03-old', () => t), w = fixture(idb, 'hp03-wipe', () => t);
        old.login('A'); old.record(9); await old.tracker.flush();
        t += 1000;
        expect(await w.tracker.clear()).toBe(true);
        old.record(99); await old.tracker.flush();
        expect((await old.tracker.report()).storageStatus).toBe('invalidated');
        t += 1000;
        const fresh = fixture(idb, 'hp03-new', () => t);
        fresh.login('A'); fresh.record(2); await fresh.tracker.flush();
        fresh.login('B'); fresh.record(5); await fresh.tracker.flush();
        expect(count(await fresh.tracker.accountReport())).toBe(5);
        fresh.login('A');
        expect(count(await fresh.tracker.accountReport())).toBe(2);
        expect(generalCount(await fresh.tracker.report())).toBe(7);
    });
});

describe('Edge cases: failure isolation, capacity and UTC clock rollback', () => {
    test.each([ACCOUNT_DB, GENERAL_DB])('EB01: partial wipe with %s inaccessible returns false; retry verifies both histories', async blocked => {
        let t = BASE;
        const idb = new IDBFactory(), seed = fixture(idb, 'eb01-seed', () => t);
        seed.login('A'); seed.record(9); await seed.tracker.flush();
        t += 1000;
        const failing = fixture(blockedDatabase(idb, blocked), 'eb01-partial', () => t);
        expect(await failing.tracker.clear()).toBe(false);
        expect((await failing.tracker.report()).storageStatus).toBe('wipe-unverified');
        t += 1000;
        const inspect = fixture(idb, 'eb01-inspect', () => t);
        inspect.login('A');
        expect(count(await inspect.tracker.accountReport())).toBe(blocked === ACCOUNT_DB ? 9 : 0);
        expect(generalCount(await inspect.tracker.report())).toBe(blocked === GENERAL_DB ? 9 : 0);
        t += 1000;
        const retry = fixture(idb, 'eb01-retry', () => t);
        expect(await retry.tracker.clear()).toBe(true);
        t += 1000;
        const fresh = fixture(idb, 'eb01-fresh', () => t);
        fresh.login('A');
        expect(count(await fresh.tracker.accountReport())).toBe(0);
        expect(generalCount(await fresh.tracker.report())).toBe(0);
    });

    test('EB02: proposed retention contract: an already saved, capacity-evicted row must not reappear as an unsaved local row', async () => {
        let t = BASE;
        const idb = new IDBFactory(), old = fixture(idb, 'eb02-old', () => t);
        old.login('A'); old.record(100); await old.tracker.flush();
        for (let i = 0; i < 80; i++) {
            t++;
            const peer = fixture(idb, 'eb02-peer-' + i, () => t);
            peer.login('A'); peer.record(1); await peer.tracker.flush();
        }
        t++;
        const fresh = fixture(idb, 'eb02-fresh', () => t);
        fresh.login('A');
        const reference = await fresh.tracker.accountReport();
        expect(reference.retention.atCapacity).toBe(true);
        expect(count(reference)).toBe(80);
        const own = await old.tracker.accountReport();
        // Capacity applies to the persisted set; genuine unsaved observations
        // may be merged separately, but this row was successfully saved already.
        expect(count(own)).toBe(80);
        expect(own.localUnflushed).toBe(false);
    }, 30000);

    test('EB03: proposed UTC retention contract: rollback across midnight must not rejuvenate prior-day observations', async () => {
        let t = BASE;
        const idb = new IDBFactory(), a = fixture(idb, 'eb03', () => t);
        a.login('A'); a.record(3); await a.tracker.flush();
        t = BASE + DAY;
        a.record(5); await a.tracker.flush();
        t = BASE + 1000;
        a.record(7); await a.tracker.flush();
        t = BASE + 7 * DAY;
        const fresh = fixture(idb, 'eb03-fresh', () => t);
        fresh.login('A');
        // Only day 1 is within the seven calendar days. The day 0 event
        // after rollback must remain day 0 or be quarantined, not day 1.
        expect(count(await fresh.tracker.accountReport())).toBe(5);
        expect(count(await a.tracker.accountReport())).toBe(5);
    });

    test('EB04: late response from A during B must not seed B evidence or modify its totals after UTC rollover', async () => {
        let t = BASE;
        const idb = new IDBFactory(), a = fixture(idb, 'eb04', () => t);
        a.login('A'); a.record(3);
        const token = a.context();
        a.login('B'); a.record(5);
        t += DAY;
        a.tracker.record(event(99), token);
        const b = await a.tracker.accountReport();
        expect(count(b)).toBe(5);
        expect(count(b, 'late')).toBe(0);
        expect(b.shadow.stage).toBe('unknown');
        a.login('A');
        const report = await a.tracker.accountReport();
        expect(count(report)).toBe(3);
        expect(count(report, 'late')).toBe(99);
        expect(report.shadow.stage).toBe('unknown');
    });
});

test('EB02 follow-up: a new event after eviction persists only new observations, even across repeated flushes', async () => {
    let t=BASE;const idb=new IDBFactory(),old=fixture(idb,'evicted',()=>t);
    old.login('A');old.record(100);await old.tracker.flush();
    for(let i=0;i<80;i++){
        t++;const peer=fixture(idb,'peer-'+i,()=>t);peer.login('A');peer.record(1);await peer.tracker.flush();
    }
    t++;old.record(2);await old.tracker.flush();
    const fresh=fixture(idb,'fresh',()=>t);fresh.login('A');
    for(const r of [await old.tracker.accountReport(),await fresh.tracker.accountReport()]){
        expect(count(r)).toBe(81);
        expect(r.windows.minute.current.serverDocuments).toBe(81);
        expect(r.anomalies.totals.serverDocuments).toBe(81);
    }
    t++;old.record(3);await old.tracker.flush();await old.tracker.flush();
    expect(count(await fresh.tracker.accountReport())).toBe(84);
    expect(count(await old.tracker.accountReport())).toBe(84);
});

test('EB03 follow-up: earlier-day events remain excluded during rollback, with explicit warning and recovery at valid day',async()=>{
    let t=BASE;const a=fixture(new IDBFactory(),'clock',()=>t);
    a.login('A');a.record(3);t+=DAY;a.record(5);await a.tracker.flush();
    t=BASE+1000;a.record(7);t+=65000;a.record(9);
    const suspect=a.tracker.accountSnapshot();
    expect(suspect.anomalies.coverage).toContain('clock-warning');
    expect(suspect.shadow.coverage).toContain('clock-warning');
    expect(suspect.windows.skippedEvents).toBe(2);
    expect(suspect.shadow.enforced).toBe(false);
    t=BASE+DAY+120000;a.record(2);await a.tracker.flush();
    t=BASE+7*DAY;
    expect(count(await a.tracker.accountReport())).toBe(7);
});

test('EB02: concurrent saves and a report after eviction never restore the saved prefix',async()=>{
    let t=BASE;const idb=new IDBFactory(),old=fixture(idb,'concurrent-old',()=>t);
    old.login('A');old.record(100);await old.tracker.flush();
    for(let i=0;i<80;i++){
        t++;const peer=fixture(idb,'concurrent-peer-'+i,()=>t);peer.login('A');peer.record(1);await peer.tracker.flush();
    }
    t++;const pending=old.tracker.accountReport();old.record(2);
    const report=await pending;
    expect(count(report)).toBe(82);
    expect(report.localUnflushed).toBe(true);
    expect(report.windows.minute.current.serverDocuments).toBe(82);
    expect(report.anomalies.totals.serverDocuments).toBe(82);
    const flush=old.tracker.flush();t++;old.record(3);
    const second=old.tracker.flush();
    await Promise.all([flush,second]);
    const fresh=fixture(idb,'concurrent-fresh',()=>t);fresh.login('A');
    for(const r of [await old.tracker.accountReport(),await fresh.tracker.accountReport()]){
        expect(count(r)).toBe(84);
        expect(r.localUnflushed).toBe(false);
        expect(r.windows.minute.current.serverDocuments).toBe(84);
        expect(r.anomalies.totals.serverDocuments).toBe(84);
    }
});

test('EB02: a second eviction cannot recover the first or second saved prefix',async()=>{
    let t=BASE;const idb=new IDBFactory(),old=fixture(idb,'twice-old',()=>t);
    old.login('A');old.record(100);await old.tracker.flush();
    async function evict(round){
        for(let i=0;i<80;i++){
            t++;const peer=fixture(idb,'twice-peer-'+round+'-'+i,()=>t);peer.login('A');peer.record(1);await peer.tracker.flush();
        }
    }
    await evict(1);t++;old.record(2);await old.tracker.flush();
    expect(count(await old.tracker.accountReport())).toBe(81);
    await evict(2);t++;
    expect(count(await old.tracker.accountReport())).toBe(80);
    old.record(3);await old.tracker.flush();
    const fresh=fixture(idb,'twice-fresh',()=>t);fresh.login('A');
    for(const r of [await old.tracker.accountReport(),await fresh.tracker.accountReport()]){
        expect(count(r)).toBe(82);
        expect(r.windows.minute.current.serverDocuments).toBe(82);
        expect(r.anomalies.totals.serverDocuments).toBe(82);
    }
});
