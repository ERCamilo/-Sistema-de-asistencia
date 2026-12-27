import indexedDBService from './IndexedDBService.js';
import {
    normalizeMiniAttendanceName,
    normalizeMiniAttendanceNumber
} from '../features/attendance/MiniAttendanceDraft.js';

const ALIASES = 'miniAttendanceAliases';
const AUDIT = 'miniAttendanceAliasAudit';
export const DEFAULT_MINI_ATTENDANCE_SITE_ID = 'sa-current-site';
export const DEFAULT_MINI_ATTENDANCE_SOURCE_ID = 'mini-whatsapp';

export function buildDefaultMiniAttendanceAliasScope(ownerUid) {
    return {
        ownerUid: String(ownerUid || 'local-device'),
        siteId: DEFAULT_MINI_ATTENDANCE_SITE_ID,
        sourceId: DEFAULT_MINI_ATTENDANCE_SOURCE_ID
    };
}

function required(value, field) {
    const normalized = String(value ?? '').trim();
    if (!normalized) throw new TypeError(`${field} is required`);
    return normalized;
}

function encodedTuple(values) {
    return values.map(value => encodeURIComponent(value)).join('|');
}

export function normalizeMiniAttendanceAliasScope(scope = {}) {
    const ownerUid = required(scope.ownerUid, 'ownerUid');
    const siteId = required(scope.siteId, 'siteId');
    const sourceId = required(scope.sourceId, 'sourceId');
    return {
        ownerUid,
        siteId,
        sourceId,
        scopeKey: encodedTuple([ownerUid, siteId, sourceId])
    };
}

// Excel has a stable source employee ID in its namespace. Its number/name
// are display snapshots, not lookup keys. Text reports have no such ID.
function isExcelScope(scope) {
    try {
        const source = JSON.parse(scope.sourceId);
        return Array.isArray(source) && source.length === 3 && source[0] === 'revisiones-excel' &&
            typeof source[1] === 'string' && !!source[1] && typeof source[2] === 'string' && !!source[2];
    } catch (_) { return false; }
}

function identity(scope, rawNumber, rawName, legacy = false) {
    const normalizedScope = normalizeMiniAttendanceAliasScope(scope);
    const sourceNumberNormalized = normalizeMiniAttendanceNumber(rawNumber);
    const sourceNameNormalized = normalizeMiniAttendanceName(rawName);
    const stable = !legacy && isExcelScope(normalizedScope);
    if (!stable && (!sourceNumberNormalized || !sourceNameNormalized)) {
        throw new TypeError('Alias source number and name are required');
    }
    return {
        ...normalizedScope,
        sourceNumberNormalized,
        sourceNameNormalized,
        ...(stable ? { stableSourceId: true } : {}),
        aliasId: stable ? encodedTuple(['mini-alias-excel-v1', normalizedScope.ownerUid, normalizedScope.siteId, normalizedScope.sourceId]) : encodedTuple([
            'mini-alias-v1',
            normalizedScope.ownerUid,
            normalizedScope.siteId,
            normalizedScope.sourceId,
            sourceNumberNormalized,
            sourceNameNormalized
        ])
    };
}

function employeeIsEligible(employee) {
    return !!employee && employee.active !== false && employee.deletedAt == null;
}

export class MiniAttendanceAliasConflictError extends Error {
    constructor(existing, proposedTargetEmployeeId) {
        super(`Alias already targets employee ${existing.targetEmployeeId}`);
        this.name = 'MiniAttendanceAliasConflictError';
        this.existing = existing;
        this.proposedTargetEmployeeId = proposedTargetEmployeeId;
    }
}

export class MiniAttendanceAliasStore {
    constructor({ db = indexedDBService, now = () => Date.now() } = {}) {
        this.db = db;
        this.now = now;
        this.auditSequence = 0;
        this.pendingMutations = new Map();
    }

    async _write(alias, eventType, previousTargetEmployeeId = null, actorUid = null) {
        const at = this.now();
        const audit = {
            auditId: encodedTuple([
                alias.aliasId,
                String(alias.revision),
                eventType,
                String(at),
                String(++this.auditSequence)
            ]),
            aliasId: alias.aliasId,
            scopeKey: alias.scopeKey,
            eventType,
            revision: alias.revision,
            previousTargetEmployeeId,
            targetEmployeeId: alias.targetEmployeeId,
            actorUid,
            at
        };
        await this.db.atomicUpdate([
            { storeName: ALIASES, data: alias },
            { storeName: AUDIT, data: audit }
        ]);
        return alias;
    }

    // The next import can open before the previous IndexedDB write completes.
    // Serialize same-scope mutations and let readers observe the durable result.
    _mutate(scopeKey, work) {
        const pending = this.pendingMutations.get(scopeKey);
        const operation = (pending || Promise.resolve()).catch(() => {}).then(work);
        this.pendingMutations.set(scopeKey, operation);
        const clear = () => {
            if (this.pendingMutations.get(scopeKey) === operation) this.pendingMutations.delete(scopeKey);
        };
        operation.then(clear, clear);
        return operation;
    }

    async _waitForMutations(scopeKey) {
        // Mutations added while waiting also belong to the current scope.
        let pending;
        while ((pending = this.pendingMutations.get(scopeKey))) {
            await pending.catch(() => {});
            if (this.pendingMutations.get(scopeKey) === pending) break;
        }
    }

    async record(input, options = {}) {
        const key = identity(input.scope, input.rawNumber, input.rawName);
        return this._mutate(key.scopeKey, () => this._record(key, input, options));
    }

    async _record(key, input, options) {
        const targetEmployeeId = required(input.targetEmployeeId, 'targetEmployeeId');
        if (options.beforeWrite) await options.beforeWrite();
        const existing = await this._readAlias(key, input.scope, input.rawNumber, input.rawName);
        if (existing && existing.targetEmployeeId !== targetEmployeeId &&
            options.allowReplace !== true) {
            throw new MiniAttendanceAliasConflictError(existing, targetEmployeeId);
        }
        const at = this.now();
        const alias = {
            ...key,
            sourceNumberSnapshot: String(input.rawNumber ?? "").trim(),
            sourceNameSnapshot: String(input.rawName ?? "").trim(),
            targetEmployeeId,
            targetNumberSnapshot: input.targetNumberSnapshot ?? null,
            targetNameSnapshot: input.targetNameSnapshot ?? null,
            revision: (existing?.revision || 0) + 1,
            active: true,
            createdAt: existing?.createdAt ?? at,
            updatedAt: at,
            tombstonedAt: null
        };
        const eventType = !existing ? 'created'
            : existing.targetEmployeeId === targetEmployeeId ? 'refreshed' : 'replaced';
        return this._write(alias, eventType, existing?.targetEmployeeId || null, options.actorUid);
    }

    async forget(input, options = {}) {
        const key = identity(input.scope, input.rawNumber, input.rawName);
        return this._mutate(key.scopeKey, () => this._forget(key, options));
    }

    async _forget(key, options) {
        if (options.beforeWrite) await options.beforeWrite();
        const existing = await this._readAlias(key, key, key.sourceNumberNormalized, key.sourceNameNormalized);
        if (!existing) return null;
        const at = this.now();
        return this._write({
            ...existing,
            ...(key.stableSourceId ? { ...key, sourceNumberNormalized: existing.sourceNumberNormalized, sourceNameNormalized: existing.sourceNameNormalized } : {}),
            revision: existing.revision + 1,
            active: false,
            updatedAt: at,
            tombstonedAt: at
        }, 'forgotten', existing.targetEmployeeId, options.actorUid);
    }

    async _readAlias(key, scope, rawNumber, rawName) {
        const direct = await this.db.get(ALIASES, key.aliasId);
        if (direct || !key.stableSourceId) return direct;
        if (typeof this.db.query === 'function') {
            const legacy = (await this.db.query(ALIASES, 'scopeKey', key.scopeKey))
                .filter(alias => alias.scopeKey === key.scopeKey && alias.aliasId !== key.aliasId)
                .sort((a,b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            // If older variants disagreed, ask again; a newer tombstone stays forgotten.
            if (legacy.length) {
                if (!legacy[0].active || legacy[0].tombstonedAt != null) return legacy[0];
                if (new Set(legacy.filter(a => a.active && a.tombstonedAt == null).map(a => a.targetEmployeeId)).size !== 1) return null;
                return legacy[0];
            }
        }
        try {
            const oldKey = identity(scope, rawNumber, rawName, true);
            const old = await this.db.get(ALIASES, oldKey.aliasId);
            if (old && old.scopeKey === key.scopeKey) return old;
        } catch (_) { /* Empty/renamed Excel snapshots are valid for the ID. */ }
        return null;
    }

    async lookup({ scope, rawNumber, rawName, employees = [] }) {
        const key = identity(scope, rawNumber, rawName);
        await this._waitForMutations(key.scopeKey);
        const alias = await this._readAlias(key, scope, rawNumber, rawName);
        if (!alias) return { status: 'missing', alias: null, employee: null };
        if (alias.scopeKey !== key.scopeKey || alias.ownerUid !== key.ownerUid ||
            alias.siteId !== key.siteId || alias.sourceId !== key.sourceId) {
            return { status: 'stale', reason: 'scope_mismatch', alias, employee: null };
        }
        if (!key.stableSourceId && (alias.sourceNumberNormalized !== key.sourceNumberNormalized ||
            alias.sourceNameNormalized !== key.sourceNameNormalized)) {
            return { status: 'stale', reason: 'identity_mismatch', alias, employee: null };
        }
        if (!alias.active || alias.tombstonedAt != null) {
            return { status: 'stale', reason: 'tombstoned', alias, employee: null };
        }
        const employee = employees.find(item => item.id === alias.targetEmployeeId);
        if (!employee) return { status: 'stale', reason: 'target_missing', alias, employee: null };
        if (!employeeIsEligible(employee)) {
            return { status: 'stale', reason: 'target_inactive', alias, employee: null };
        }
        return { status: 'remembered', alias, employee };
    }

    async list(scope, { includeInactive = false } = {}) {
        const normalizedScope = normalizeMiniAttendanceAliasScope(scope);
        await this._waitForMutations(normalizedScope.scopeKey);
        const aliases = await this.db.query(ALIASES, 'scopeKey', normalizedScope.scopeKey);
        return aliases
            .filter(alias => includeInactive || (alias.active === true && alias.tombstonedAt == null))
            .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
    }

    async forgetAll(scope, options = {}) {
        const aliases = await this.list(scope);
        for (const alias of aliases) {
            await this.forget({
                scope,
                rawNumber: alias.sourceNumberSnapshot,
                rawName: alias.sourceNameSnapshot
            }, options);
        }
        return { forgottenCount: aliases.length };
    }

    async history(aliasId) {
        return this.db.query(AUDIT, 'aliasId', aliasId);
    }
}

export const miniAttendanceAliasStore = new MiniAttendanceAliasStore();
export default MiniAttendanceAliasStore;
