/**
 * Coordinates Petty Cash listeners across tabs.
 *
 * One tab owns an IndexedDB lease and opens Firestore listeners. Followers
 * receive the same snapshots through BroadcastChannel, avoiding one billed
 * listener set per open tab. If the leader disappears, the lease expires and
 * a follower takes over on the next heartbeat.
 */

import { indexedDBService } from './IndexedDBService.js';
import { PettyCashLiveSync } from './PettyCashLiveSync.js';

const COLLECTIONS = ['projects', 'periods', 'movements'];
const LEASE_MS = 15_000;
const HEARTBEAT_MS = 5_000;

function createOwnerId() {
    try {
        if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    } catch { /* fallback below */ }
    return `pc-tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function defaultChannelFactory(name) {
    try {
        return typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
    } catch {
        return null;
    }
}

export function createPettyCashLiveSyncCoordinator({
    liveSync = PettyCashLiveSync,
    leaseStore = indexedDBService,
    channelFactory = defaultChannelFactory,
    ownerId = createOwnerId(),
    leaseMs = LEASE_MS,
    heartbeatMs = HEARTBEAT_MS,
    setIntervalFn = (callback, delay) => setInterval(callback, delay),
    clearIntervalFn = (timer) => clearInterval(timer)
} = {}) {
    let activeUid = null;
    let activeConfig = null;
    let channel = null;
    let timer = null;
    let leader = false;
    let legacy = false;
    let sessionGen = 0;
    const pendingSnapshots = new Map();

    const LEASE_PREFIX = 'attendance-app-petty-cash-listeners';
    const leaseName = () => `${LEASE_PREFIX}:${activeUid}`;
    const channelName = () => `attendance-app-petty-cash:${activeUid}`;

    function validConfig(config) {
        return COLLECTIONS.some((collectionName) =>
            typeof config?.[collectionName]?.subscribe === 'function' &&
            typeof config?.[collectionName]?.onApply === 'function'
        );
    }

    function leaderConfig() {
        return Object.fromEntries(COLLECTIONS.map(
            (collectionName) => [collectionName, wrappedCollection(collectionName)]
        ));
    }

    function wrappedCollection(collectionName) {
        const item = activeConfig?.[collectionName];
        if (!item) return item;
        const expectedGen = sessionGen;
        const expectedUid = activeUid;
        return {
            subscribe: item.subscribe,
            onApply: async (items, meta) => {
                if (sessionGen !== expectedGen || activeUid !== expectedUid || activeConfig?.[collectionName] !== item) return;
                if (meta !== undefined) await item.onApply(items, meta);
                else await item.onApply(items);
                if (leader && sessionGen === expectedGen && activeUid === expectedUid && activeConfig?.[collectionName] === item) {
                    channel?.postMessage({
                        type: 'snapshot',
                        collection: collectionName,
                        scopeKey: item.scopeKey,
                        items,
                        ...(meta !== undefined ? { meta } : {})
                    });
                }
            }
        };
    }

    async function becomeLeader() {
        if (leader || legacy || !activeConfig) return;
        leader = true;
        liveSync.start(leaderConfig());
    }

    async function relinquishLeadership() {
        if (!leader) return;
        leader = false;
        liveSync.stop();
    }

    async function tryAcquireLeadership() {
        if (!activeUid || legacy) return false;
        const expectedGen = sessionGen;
        const expectedUid = activeUid;
        const targetLease = leaseName();
        let acquired = false;
        try {
            acquired = await leaseStore.acquireLease(targetLease, ownerId, leaseMs);
        } catch {
            acquired = false;
        }
        if (sessionGen !== expectedGen || activeUid !== expectedUid || legacy) {
            if (acquired) {
                try { await leaseStore.releaseLease(targetLease, ownerId); } catch { /* expires */ }
            }
            return false;
        }
        if (acquired) await becomeLeader();
        return acquired;
    }

    async function heartbeat() {
        if (!activeUid || legacy) return;
        const expectedGen = sessionGen;
        const expectedUid = activeUid;
        if (!leader) {
            await tryAcquireLeadership();
            return;
        }
        let renewed = false;
        try {
            renewed = await leaseStore.renewLease(leaseName(), ownerId, leaseMs);
        } catch {
            renewed = false;
        }
        if (sessionGen !== expectedGen || activeUid !== expectedUid || legacy) return;
        if (!renewed) {
            await relinquishLeadership();
            await tryAcquireLeadership();
        }
    }

    function applyFollowerSnapshot(onApply, items, meta) {
        if (typeof liveSync.applyGuarded === 'function') {
            return meta !== undefined
                ? liveSync.applyGuarded(onApply, items, meta)
                : liveSync.applyGuarded(onApply, items);
        }
        return meta !== undefined ? onApply(items, meta) : onApply(items);
    }

    async function teardown() {
        const prevUid = activeUid;
        const wasLeader = leader;
        if (timer !== null) clearIntervalFn(timer);
        timer = null;
        if (leader || legacy) liveSync.stop();
        try { channel?.close(); } catch { /* noop */ }
        channel = null;
        leader = false;
        legacy = false;
        activeConfig = null;
        activeUid = null;
        pendingSnapshots.clear();
        if (wasLeader && prevUid) {
            try { await leaseStore.releaseLease(`${LEASE_PREFIX}:${prevUid}`, ownerId); } catch { /* expires */ }
        }
    }

    return {
        async start({ uid, config } = {}) {
            const cleanUid = String(uid || '').trim();
            if (!cleanUid || !validConfig(config)) return 'inactive';
            if (activeUid === cleanUid && activeConfig) {
                return legacy ? 'legacy' : (leader ? 'leader' : 'follower');
            }
            const expectedGen = ++sessionGen;
            if (activeUid) await teardown();
            if (sessionGen !== expectedGen) return 'inactive';

            activeUid = cleanUid;
            activeConfig = config;
            channel = channelFactory(channelName());
            if (!channel) {
                legacy = true;
                liveSync.start(activeConfig);
                return 'legacy';
            }

            channel.onmessage = async (event) => {
                if (sessionGen !== expectedGen || activeUid !== cleanUid) return;
                const message = event?.data;
                if (leader || message?.type !== 'snapshot') return;
                const item = activeConfig?.[message.collection];
                if (!item || typeof item.onApply !== 'function' || !Array.isArray(message.items)) return;
                if ((item.scopeKey || '') !== (message.scopeKey || '')) {
                    pendingSnapshots.set(message.collection, message);
                    return;
                }
                await applyFollowerSnapshot(item.onApply, message.items, message.meta);
            };

            await tryAcquireLeadership();
            if (sessionGen !== expectedGen || activeUid !== cleanUid) return 'inactive';
            timer = setIntervalFn(() => heartbeat().catch(() => undefined), heartbeatMs);
            return leader ? 'leader' : 'follower';
        },

        async stop() {
            sessionGen += 1;
            await teardown();
        },

        replaceCollection(collectionName, item) {
            if (!activeConfig || !COLLECTIONS.includes(collectionName)) return false;
            if (typeof item?.subscribe !== 'function' || typeof item?.onApply !== 'function') {
                return false;
            }
            activeConfig[collectionName] = item;
            if (!leader && !legacy) {
                const pending = pendingSnapshots.get(collectionName);
                if (pending && (pending.scopeKey || '') === (item.scopeKey || '')) {
                    pendingSnapshots.delete(collectionName);
                    Promise.resolve(applyFollowerSnapshot(item.onApply, pending.items, pending.meta)).catch(() => undefined);
                }
                return true;
            }
            if (typeof liveSync.replace === 'function') {
                return liveSync.replace(collectionName, wrappedCollection(collectionName));
            }
            liveSync.stop();
            return liveSync.start(legacy ? activeConfig : leaderConfig());
        },

        isLeader() {
            return leader;
        },

        uid() {
            return activeUid;
        },

        role() {
            if (!activeUid) return 'inactive';
            if (legacy) return 'legacy';
            return leader ? 'leader' : 'follower';
        }
    };
}

export const PettyCashLiveSyncCoordinator = createPettyCashLiveSyncCoordinator();

export default PettyCashLiveSyncCoordinator;
