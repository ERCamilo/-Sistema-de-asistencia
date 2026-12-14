import { createAttendanceRangeLoader } from '../modules/services/AttendanceRangeLoader.js';

function makeHarness(overrides = {}) {
    let attendance = {
        'e1-2026-01-10': {
            employeeId: 'e1', date: '2026-01-10', updatedAt: 10, lastAccessed: 100
        }
    };
    const deps = {
        fetchRange: jest.fn().mockResolvedValue({}),
        readAttendance: () => attendance,
        writeAttendance: jest.fn(next => { attendance = next; }),
        persistRecords: jest.fn().mockResolvedValue(undefined),
        onApplied: jest.fn(),
        now: () => 500,
        ...overrides
    };
    return { loader: createAttendanceRangeLoader(deps), deps, getAttendance: () => attendance };
}

describe('AttendanceRangeLoader', () => {
    test('fetches, merges and persists the requested range with a real access timestamp', async () => {
        const remote = {
            'e2-2026-01-10': { employeeId: 'e2', date: '2026-01-10', updatedAt: 20 }
        };
        const { loader, deps, getAttendance } = makeHarness({
            fetchRange: jest.fn().mockResolvedValue(remote)
        });

        const result = await loader.ensureRange('2026-01-01', '2026-01-31');

        expect(deps.fetchRange).toHaveBeenCalledWith('2026-01-01', '2026-01-31');
        expect(getAttendance()['e1-2026-01-10'].lastAccessed).toBe(500);
        expect(getAttendance()['e2-2026-01-10'].lastAccessed).toBe(500);
        expect(deps.persistRecords).toHaveBeenCalledWith(expect.arrayContaining([
            expect.objectContaining({ key: 'e1-2026-01-10', lastAccessed: 500 }),
            expect.objectContaining({ key: 'e2-2026-01-10', lastAccessed: 500 })
        ]));
        expect(deps.onApplied).toHaveBeenCalledWith(['2026-01-10']);
        expect(result).toEqual({ count: 2, dateKeys: ['2026-01-10'] });
    });

    test('does not touch records outside the requested range', async () => {
        const { loader, deps, getAttendance } = makeHarness();

        await loader.ensureRange('2026-02-01', '2026-02-28');

        expect(getAttendance()['e1-2026-01-10'].lastAccessed).toBe(100);
        expect(deps.persistRecords).toHaveBeenCalledWith([]);
    });

    test('coalesces concurrent requests for the same range', async () => {
        let resolveFetch;
        const fetchRange = jest.fn(() => new Promise(resolve => { resolveFetch = resolve; }));
        const { loader } = makeHarness({ fetchRange });

        const first = loader.ensureRange('2026-01-01', '2026-01-31');
        const second = loader.ensureRange('2026-01-01', '2026-01-31');
        resolveFetch({});

        await Promise.all([first, second]);
        expect(fetchRange).toHaveBeenCalledTimes(1);
    });

    test('rejects invalid or inverted ranges before touching dependencies', async () => {
        const { loader, deps } = makeHarness();

        await expect(loader.ensureRange('not-a-date', '2026-01-31')).rejects.toThrow('Invalid attendance range');
        await expect(loader.ensureRange('2026-02-01', '2026-01-31')).rejects.toThrow('Invalid attendance range');

        expect(deps.fetchRange).not.toHaveBeenCalled();
        expect(deps.writeAttendance).not.toHaveBeenCalled();
    });

});

test('does not change memory or indices when IndexedDB aborts the range write', async () => {
    const { loader, deps, getAttendance } = makeHarness({
        persistRecords: jest.fn().mockRejectedValue(new Error('disk failure'))
    });
    const before = getAttendance();
    await expect(loader.ensureRange('2026-01-01', '2026-01-31')).rejects.toThrow('disk failure');
    expect(getAttendance()).toBe(before);
    expect(deps.onApplied).not.toHaveBeenCalled();
});

test('publishes durable records without overwriting a concurrent in-memory edit', async () => {
    const key = 'e1-2026-01-10';
    let finish;
    let begin;
    const started = new Promise(resolve => { begin = resolve; });
    const { loader, deps, getAttendance } = makeHarness({
        persistRecords: jest.fn(records => {
            begin();
            return new Promise(resolve => { finish = () => resolve(records); });
        })
    });
    const pending = loader.ensureRange('2026-01-01', '2026-01-31');
    await started;
    deps.writeAttendance({ [key]: { ...getAttendance()[key], updatedAt: 99, hoursWorked: 10 } });
    finish();
    await pending;
    expect(getAttendance()[key]).toMatchObject({ updatedAt: 99, hoursWorked: 10, lastAccessed: 500 });
    expect(deps.onApplied).toHaveBeenCalledTimes(1);
});

test('can load the complete history for destructive integrity checks', async () => {
    const { loader, deps } = makeHarness();
    await loader.ensureAll();
    expect(deps.fetchRange).toHaveBeenCalledWith(null, null, { requireComplete: true, allowLocalHistory: false });
    expect(deps.persistRecords).toHaveBeenCalledWith([
        expect.objectContaining({ key: 'e1-2026-01-10', lastAccessed: 500 })
    ]);
});

test('does not mutate state or IndexedDB when the cloud read fails', async () => {
    const { loader, deps, getAttendance } = makeHarness({
        fetchRange: jest.fn().mockRejectedValue(new Error('offline'))
    });

    await expect(loader.ensureRange('2026-01-01', '2026-01-31')).rejects.toThrow('offline');

    expect(getAttendance()['e1-2026-01-10'].lastAccessed).toBe(100);
    expect(deps.writeAttendance).not.toHaveBeenCalled();
    expect(deps.persistRecords).not.toHaveBeenCalled();
});


test('confirming a deletion reads again even if an earlier full history request is pending', async () => {
    const key = 'e2-2026-01-09';
    const history = { [key]: { employeeId: 'e2', date: '2026-01-09', hoursWorked: 10, updatedAt: 20 } };
    let finishEarlier;
    const fetchRange = jest.fn()
        .mockImplementationOnce(() => new Promise(resolve => { finishEarlier = resolve; }))
        .mockResolvedValueOnce(history);
    const { loader, getAttendance } = makeHarness({ fetchRange });
    const earlier = loader.ensureAll();
    try {
        const confirmed = loader.ensureAll({ fresh: true });
        expect(fetchRange).toHaveBeenCalledTimes(2);
        await expect(confirmed).resolves.toMatchObject({ dateKeys: ['2026-01-09', '2026-01-10'] });
    } finally {
        finishEarlier({});
        await earlier;
    }
    expect(getAttendance()[key]).toMatchObject({ hoursWorked: 10 });
});
