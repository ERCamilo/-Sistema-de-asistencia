// Regression: only proven absence may release the existing restore gate.
import {
    DETACHED_RESTORE_LS_KEY, getDetachedRestore, isDetachedRestoreSyncBlocked,
    markDetachedRestore, clearDetachedRestore, runDetachedRestoreLoginGate
} from '../modules/services/DetachedRestoreGuard.js';

const identity = { uid: 'fictional-account' };
const effects = () => ({
    user: identity, ask: jest.fn(async () => null),
    upload: jest.fn(), useCloud: jest.fn(), logout: jest.fn(async () => {})
});
beforeEach(() => clearDetachedRestore());
afterEach(() => { jest.restoreAllMocks(); clearDetachedRestore(); });

test.each(['', 'false', 'true', '0', '1', 'null', '""', '"old"', '[]', '[1]', '{broken'])(
    'present unreadable marker %j keeps restored data pending and asks before normal login',
    async raw => {
        localStorage.setItem(DETACHED_RESTORE_LS_KEY, raw);
        expect(getDetachedRestore()).toMatchObject({ unreadable: true, hasPettyCash: true });
        expect(isDetachedRestoreSyncBlocked()).toBe(true);
        const deps = effects();
        expect(await runDetachedRestoreLoginGate(deps)).toMatchObject({ proceed: false, choice: 'logout' });
        expect(deps.ask).toHaveBeenCalledWith({ user: identity, marker: expect.objectContaining({ unreadable: true }) });
        expect(deps.logout).toHaveBeenCalledTimes(1);
        expect(deps.upload).not.toHaveBeenCalled();
        expect(deps.useCloud).not.toHaveBeenCalled();
        expect(localStorage.getItem(DETACHED_RESTORE_LS_KEY)).toBe(raw);
    }
);

test('unavailable reading is not treated as absence', async () => {
    const get = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw Error('fictional storage read failure'); });
    expect(getDetachedRestore()).toMatchObject({ unreadable: true, hasPettyCash: true });
    expect(isDetachedRestoreSyncBlocked()).toBe(true);
    const deps = effects();
    expect(await runDetachedRestoreLoginGate(deps)).toMatchObject({ proceed: false });
    expect(deps.logout).toHaveBeenCalledTimes(1);
    get.mockRestore();
});

test('confirmed absence allows ordinary login without a prompt', async () => {
    expect(getDetachedRestore()).toBeNull();
    expect(isDetachedRestoreSyncBlocked()).toBe(false);
    const deps = effects();
    expect(await runDetachedRestoreLoginGate(deps)).toEqual({ proceed: true, choice: null });
    expect(deps.ask).not.toHaveBeenCalled();
    expect(deps.logout).not.toHaveBeenCalled();
});

test('ordinary valid marker preserves its fields and existing decision flow', async () => {
    expect(markDetachedRestore({ previousUid: 'previous-fictional', now: 12345, hasPettyCash: false })).toBe(true);
    expect(getDetachedRestore()).toEqual({ previousUid: 'previous-fictional', restoredAt: 12345, hasPettyCash: false });
    expect(isDetachedRestoreSyncBlocked()).toBe(true);
    const deps = effects();
    deps.ask.mockResolvedValue('upload');
    deps.upload.mockResolvedValue({ ok: true });
    expect(await runDetachedRestoreLoginGate(deps)).toMatchObject({ proceed: true, choice: 'upload', ok: true });
    expect(getDetachedRestore()).toBeNull();
});
