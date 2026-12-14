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

/** Loads an explicit attendance range and marks only that user request as access. */
export function createAttendanceRangeLoader({
    fetchRange,
    readAttendance,
    writeAttendance,
    persistRecords,
    onApplied = () => {},
    isCurrent = () => true,
    publishCommitted = null,
    now = Date.now
}) {
    const inFlight = new Map();

    async function load(startDate, endDate) {
        const check = () => { if (!isCurrent()) throw Object.assign(Error('Cambió el contexto del rango de asistencia.'),{code:'stale-session'}); };
        check();
        const remote = await fetchRange(startDate, endDate);
        check();
        const merged = mergeAttendanceRecords(readAttendance(), remote);
        const accessedAt = now();
        const touched = [];
        const dateKeys = new Set();

        for (const [key, record] of Object.entries(merged)) {
            const date = recordDate(key, record);
            if ((startDate && date < startDate) || (endDate && date > endDate)) continue;
            const accessed = { ...record, lastAccessed: accessedAt };
            merged[key] = accessed;
            touched.push({ ...accessed, key });
            if (date) dateKeys.add(date);
        }

        // Publish only after durable success. The protected production path
        // reprojects against the latest restore queue before touching memory.
        const persisted = publishCommitted
            ? await persistRecords(touched,startDate,endDate)
            : await persistRecords(touched);
        check();
        let count=touched.length;
        if (publishCommitted) {
            const published=await publishCommitted(persisted,startDate,endDate);
            check();
            dateKeys.clear();
            const actual=Array.isArray(published)?published:persisted.records;
            count=actual.length;
            for (const record of actual) if (record.date) dateKeys.add(record.date);
        } else {
            const latest = readAttendance();
            const committed = Object.fromEntries((Array.isArray(persisted)?persisted:touched).map(r=>[r.key,r]));
            const applied = mergeAttendanceRecords(latest,committed);
            for (const key of Object.keys(committed)) {
                applied[key] = {...applied[key],lastAccessed:Math.max(latest[key]?.lastAccessed||0,committed[key].lastAccessed||0)};
            }
            writeAttendance(applied);
        }
        const sortedDateKeys = [...dateKeys].sort();
        onApplied(sortedDateKeys);
        return { count, dateKeys: sortedDateKeys };
    }

    return {
        ensureRange(startDate, endDate) {
            if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || startDate > endDate) {
                return Promise.reject(new Error('Invalid attendance range'));
            }
            const key = `${startDate}:${endDate}`;
            if (inFlight.has(key)) return inFlight.get(key);
            const request = load(startDate, endDate).finally(() => inFlight.delete(key));
            inFlight.set(key, request);
            return request;
        },
        ensureAll() {
            const key = '*';
            if (inFlight.has(key)) return inFlight.get(key);
            const request = load(null, null).finally(() => inFlight.delete(key));
            inFlight.set(key, request);
            return request;
        }
    };
}

export default createAttendanceRangeLoader;
