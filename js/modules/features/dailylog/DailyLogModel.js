import { entityInScope } from '../projects/EntityProjectScope.js';
import { getOfficialProjectId } from '../pettycash/PettyCashOfficialLink.js';

export const DAILY_EVENT_TYPES = Object.freeze({
    pour: 'Vaciado', delivery: 'Entrega', visit: 'Visita', interruption: 'Interrupción', other: 'Otro'
});

export function dailyLogDate(date = new Date()) {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santo_Domingo' }).format(date);
}

export function validDailyLogDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T12:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function describeDailyEvent(fields) {
    const description = String(fields.description ?? '').trim();
    const time = fields.time || null;
    if (!Object.hasOwn(DAILY_EVENT_TYPES, fields.kind)) throw Error('Selecciona un tipo de evento.');
    if (!description || description.length > 2000) throw Error('Escribe una descripción de hasta 2.000 caracteres.');
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('Selecciona una hora válida.');
    return { kind: fields.kind, description, time };
}

export function summarizeWorkDay(records, positions, day, scope) {
    const names = new Map(positions.filter(p => entityInScope(p, scope)).map(p => [String(p.id), p.name]));
    const people = new Map();
    for (const row of records) {
        if (row.date !== day || !row.present || row.deletedAt != null || row.employeeId == null || !entityInScope(row, scope)) continue;
        const id = String(row.employeeId);
        const worked = (row.positionHours || []).filter(part => part.positionId != null && (Number(part.hours) > 0 || Number(part.overtimeHours) > 0));
        const ids = worked.length ? worked.map(part => String(part.positionId)) : [row.selectedPosition == null ? null : String(row.selectedPosition)];
        const known = people.get(id) || new Set();
        ids.forEach(position => known.add(position));
        people.set(id, known);
    }
    const byPosition = new Map();
    for (const ids of people.values()) for (const id of ids) byPosition.set(id, (byPosition.get(id) || 0) + 1);
    return {
        total: people.size,
        multiple: [...people.values()].filter(set => set.size > 1).length,
        positions: [...byPosition].map(([id, count]) => ({id, count, name: id == null ? 'Sin puesto' : names.get(id) || 'Puesto no disponible'}))
            .sort((a,b) => b.count - a.count || a.name.localeCompare(b.name,'es'))
    };
}

export function summarizeCashDay({cajas, periods, movements, projectId, day}) {
    const ownCashIds = new Set(cajas.filter(caja => caja.deletedAt == null && getOfficialProjectId(caja) === projectId).map(caja => String(caja.id)));
    const ownPeriods = new Set(periods.filter(period => period.deletedAt == null && ownCashIds.has(String(period.projectId))).map(period => String(period.id)));
    const categories = new Map();
    const expenses = [];
    const seen = new Set();
    let total = 0;
    for (const movement of movements) {
        if (movement.date !== day || movement.type !== 'gasto' || movement.deletedAt != null || movement.voidedAt != null || movement.voided === true || !ownPeriods.has(String(movement.periodId)) || !movement.id || seen.has(movement.id)) continue;
        const cents = Math.round(Number(movement.amount) * 100);
        if (!Number.isSafeInteger(cents) || cents < 0) continue;
        seen.add(movement.id);
        const category = String(movement.category || '').trim() || 'Sin categoría';
        categories.set(category, (categories.get(category) || 0) + cents);
        total += cents;
        expenses.push({ id: movement.id, category, cents, description: String(movement.description || 'Gasto') });
    }
    return { total, expenses, categories: [...categories].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0],'es')) };
}
