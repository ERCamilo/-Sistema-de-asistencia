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
