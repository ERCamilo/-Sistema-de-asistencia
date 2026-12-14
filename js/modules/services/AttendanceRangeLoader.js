import { mergeAttendanceRecords } from '../features/attendance/AttendanceMerge.js';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateKey(value) {
    if (!DATE_KEY.test(value || '')) return false;
    const parsed = new Date(`${value}T00:00:00`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function recordDate(key, record) {
    return record?.date || String(key).slice(-10);
}

function publishDurableAttendance(latest, committed) {
    const applied = mergeAttendanceRecords(latest, committed);
    for (const key of Object.keys(committed)) {
        applied[key] = { ...applied[key], lastAccessed: Math.max(latest?.[key]?.lastAccessed || 0, committed[key].lastAccessed) };
    }
    return applied;
}

/** Loads an explicit attendance range and marks only that user request as access. */
export function createAttendanceRangeLoader({
    fetchRange,
    readAttendance,
    writeAttendance,
    persistRecords,
    onApplied = () => {},
    isCurrent = () => true,
    now = Date.now
}) {
    const inFlight = new Map();

    async function load(startDate, endDate, options) {
        const remote = options
            ? await fetchRange(startDate, endDate, options)
            : await fetchRange(startDate, endDate);
        if (!isCurrent()) throw new Error('Cambió el contexto del rango de asistencia.');
        const merged = mergeAttendanceRecords(readAttendance(), remote);
        const accessedAt = now();
        const touched = [];
        const dateKeys = new Set();

        for (const [key, record] of Object.entries(merged)) {
            const date = recordDate(key, record);
            if ((startDate && date < startDate) || (endDate && date > endDate)) continue;
            const accessed = { ...record, lastAccessed: accessedAt };
            merged[key] = accessed;
            touched.push({ key, ...accessed });
            if (date) dateKeys.add(date);
        }

        const persisted = await persistRecords(touched);
        if (!isCurrent()) throw new Error('Cambió el contexto del rango de asistencia.');
        const committed = Object.fromEntries((Array.isArray(persisted) ? persisted : touched).map(record => [record.key, record]));
        writeAttendance(publishDurableAttendance(readAttendance(), committed));
        const sortedDateKeys = [...dateKeys].sort();
        onApplied(sortedDateKeys);
        return { count: touched.length, dateKeys: sortedDateKeys };
    }

    return {
        ensureRange(startDate, endDate, { requireComplete = false, remoteAlreadyApplied = false } = {}) {
            if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || startDate > endDate) {
                return Promise.reject(new Error('Invalid attendance range'));
            }
            const key = `${startDate}:${endDate}:${requireComplete}:${remoteAlreadyApplied}`;
            if (inFlight.has(key)) return inFlight.get(key);
            const options = requireComplete ? (remoteAlreadyApplied ? { requireComplete, remoteAlreadyApplied } : { requireComplete }) : undefined;
            const request = load(startDate, endDate, options).finally(() => inFlight.delete(key));
            inFlight.set(key, request);
            return request;
        },
        ensureAll({ allowLocalHistory = false, fresh = false } = {}) {
            // A destructive confirmation must not reuse an earlier in-flight scan.
            if (fresh) return load(null, null, { requireComplete: true, allowLocalHistory });
            const key = '*:' + allowLocalHistory;
            if (inFlight.has(key)) return inFlight.get(key);
            const request = load(null, null, { requireComplete: true, allowLocalHistory }).finally(() => inFlight.delete(key));
            inFlight.set(key, request);
            return request;
        }
    };
}

export default createAttendanceRangeLoader;
