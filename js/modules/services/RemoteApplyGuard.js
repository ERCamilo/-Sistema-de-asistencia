// All incoming domains share the legacy boolean read by PersistenceService,
// but only the owner of a lease may release it. The boolean is a projection,
// not an ownership token. No cloud operations are performed here.
const leases = new Set();
const channels = new Map();

function publish() {
    if (typeof window !== 'undefined') window._isApplyingRemoteData = leases.size > 0;
}

export function acquireRemoteApplyGuard() {
    const token = Symbol('remote-apply');
    leases.add(token);
    publish();
    return () => {
        if (leases.delete(token)) publish();
    };
}

// Compatibility for mirror and zonal batch paths that still hold a guard
// across multiple callbacks. Their internal timer ownership is a separate
// contract; neither channel can release another domain's lease.
export function setRemoteApplyChannel(channel, active) {
    if (active) {
        if (!channels.has(channel)) channels.set(channel, acquireRemoteApplyGuard());
    } else {
        const release = channels.get(channel);
        channels.delete(channel);
        release?.();
    }
}

export function hasRemoteApplyChannel(channel) {
    return channels.has(channel);
}

// A mirror snapshot replaces the previous operation within the same session.
// Cancellation owns its timer and lease; it cannot cancel another domain.
export function createLatestRemoteApply() {
    let active = null;
    return {
        cancel() { active?.finish(); },
        begin(contextCurrent) {
            const release = acquireRemoteApplyGuard();
            active?.finish();
            let timer = null, finished = false;
            const op = {
                isCurrent: () => !finished && active === op && contextCurrent(),
                release,
                finish() {
                    if (finished) return;
                    finished = true;
                    if (timer !== null) clearTimeout(timer);
                    timer = null;
                    if (active === op) active = null;
                    release();
                },
                schedule(task, delay, onError = console.warn) {
                    if (!op.isCurrent()) { op.finish(); return; }
                    if (timer !== null) clearTimeout(timer);
                    timer = setTimeout(async () => {
                        timer = null;
                        try {
                            if (op.isCurrent()) await task();
                        } catch (error) {
                            if (op.isCurrent()) onError(error);
                        } finally {
                            op.finish();
                        }
                    }, delay);
                }
            };
            active = op;
            return op;
        }
    };
}
