import { indexedDBService } from './IndexedDBService.js';
import { reviewAllocation, validDate } from '../features/attendance/RevisionesImportService.js';

const byDate = (a, b) => a.date.localeCompare(b.date);
const inRange = (day, { desde, hasta }) => day.date >= desde && day.date <= hasta;

function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
}

async function digest(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(stable(value)));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// No guardar fichas, sueldos, textos ni una copia de las asistencias. La referencia
// cambia cuando se modifica la revisión, la ficha, un puesto o el registro local.
export async function draftIndex(rows, hash = digest, combine = false, signal) {
    const fingerprint = async ({ item }) => {
        const { key, date, day, employee, jobs, existing } = item;
        const { lastAccessed, key: unused, ...local } = existing || {};
        const context = employee && [employee.id, employee.positions, employee.positionAssignments,
            employee.positionSalaries, employee.number, employee.name];
        const fields = [key, day, context, jobs, existing ? local : null];
        if (combine && (day.horasExtraAutorizadas > 0 || existing?.overtimeHours > 0)) fields.push('normal');
        const token = await hash(fields);
        return { key, date, token };
    };
    const tokens = new Map(), days = new Map();
    // Limitar el trabajo en vuelo y dejar atender eventos al consultar períodos grandes.
    const batchSize = 128;
    for (let start = 0; start < rows.length; start += batchSize) {
        if (signal?.aborted) throw new Error('Consulta cancelada');
        const batch = await Promise.all(rows.slice(start, start + batchSize).map(fingerprint));
        for (const { key, date, token } of batch) {
            if (!days.has(date)) days.set(date, []);
            days.get(date).push(token);
            tokens.set(key, { date, token });
        }
        if (start + batchSize < rows.length && globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    }
    const fingerprints = new Map(await Promise.all([...days].map(async ([date, list]) =>
        [date, await hash(list.sort())])));
    return { tokens, fingerprints };
}

export function draftDays(index, choices, confirmed) {
    const days = new Map();
    const include = date => {
        if (!days.has(date)) days.set(date, { date, confirmed: confirmed.has(date) ? index.fingerprints.get(date) : null, choices: [] });
        return days.get(date);
    };
    for (const date of confirmed) if (index.fingerprints.has(date)) include(date);
    for (const [key, choice] of choices) {
        const ref = index.tokens.get(key);
        if (ref) include(ref.date).choices.push({ ...choice, ref: ref.token });
    }
    return [...days.values()].sort(byDate);
}

function checkedChoice(data, item) {
    const { action, positionId, parts } = data;
    if (action === 'local' || action === 'pending') return { action };
    if (action !== 'manual' && action !== 'remote') return null;
    if (parts != null) {
        if (!Array.isArray(parts) || parts.length > item.jobs.length ||
            parts.some(p => !p || !item.jobs.some(j => String(j.id) === p.positionId)) ||
            new Set(parts.map(p => p.positionId)).size !== parts.length) return null;
        if (!reviewAllocation(parts, item.jobs, item.source, action === 'manual')) return null;
        return { action, parts: parts.map(p => ({ positionId: p.positionId, hours: p.hours, overtimeHours: p.overtimeHours })) };
    }
    if (action === 'manual') return null;
    if (positionId == null) return { action };
    return item.needsPosition && item.jobs.some(job => String(job.id) === positionId) ? { action, positionId } : null;
}

export function restoreDraft(index, review, days) {
    const byRef = new Map(review.map(item => [index.tokens.get(item.key)?.token, item]));
    const choices = new Map(), confirmed = new Set();
    let skipped = 0;
    for (const day of days) {
        if (!validDate(day?.date) || !Array.isArray(day.choices)) continue;
        let valid = true;
        for (const entry of day.choices) {
            const item = byRef.get(entry?.ref);
            const choice = item?.date === day.date && !choices.has(item.key) && checkedChoice(entry, item);
            if (choice) choices.set(item.key, choice);
            else { skipped++; valid = false; }
        }
        if (day.confirmed) {
            if (valid && index.fingerprints.get(day.date) === day.confirmed) confirmed.add(day.date);
            else skipped++;
        }
    }
    return { choices, confirmed, skipped };
}

export class RevisionesDraftStore {
    constructor({ uid, origin, target, db = indexedDBService, assertCurrent }) {
        if (!uid || !origin || !target) throw new Error('Falta identificar la cuenta y la obra.');
        this.key = 'sa-review-v1:' + JSON.stringify([uid, origin, target]);
        this.db = db;
        this.assertCurrent = assertCurrent;
        this.pending = Promise.resolve();
    }

    // Las escrituras se hacen en orden aunque la persona cambie rápidamente de pestaña.
    async read(range) {
        await this.pending;
        this.assertCurrent();
        const row = await this.db.get('settings', this.key);
        this.assertCurrent();
        this.rev = row?.rev || 0;
        return (row?.days || []).filter(d => inRange(d, range));
    }

    async lastRange() {
        const record = await this.db.get('settings', this.key);
        this.assertCurrent();
        return record?.days?.length ? record.range : null;
    }

    save(range, days, combine = false) {
        const task = this.pending.then(async () => {
            this.assertCurrent();
            const row = await this.db.atomicMutate('settings', this.key, current => {
                this.assertCurrent();
                if ((current?.rev || 0) !== this.rev) {
                    throw new Error('Cambió el borrador en otra pestaña. Consulta de nuevo antes de continuar.');
                }
                const retained = (current?.days || []).filter(d => !inRange(d, range));
                const merged = [...retained, ...days.map(d => ({ ...d, combine }))].sort(byDate);
                const last = merged.at(-1);
                const recent = days.length ? range : last && { desde: last.date, hasta: last.date };
                return { write: true, value: { key: this.key, rev: this.rev + 1, days: merged, range: recent || null } };
            });
            this.rev = row.rev;
        });
        this.pending = task.catch(() => {});
        return task;
    }
}
