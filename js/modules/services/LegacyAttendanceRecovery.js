// Una fila anterior al sello de cuenta nunca entra en el drenado automático.
function same(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object'
        || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)
        || !(Array.isArray(a) || Object.getPrototypeOf(a) === Object.prototype)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b,k) && same(a[k],b[k]));
}

const ATTENDANCE_FIELDS = new Set([
    'employeeId','date','present','hoursWorked','overtimeHours','isHoliday','selectedPosition',
    'multiPosition','positionHours','positionAssignments','notes','noteUpdatedAt','noteCard',
    'voiceNoteRequests','updatedAt','deletedAt','projectId','miniImportAudit','_isDirty'
]);

// La referencia de voz identifica al actor, no contiene la grabación.
// Una nota sin actor sólo se puede conciliar si ya está íntegra en la nube.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function validNote(record, uid, seen) {
    const {notes, noteCard, noteUpdatedAt, voiceNoteRequests: sources = []} = record;
    if (!Array.isArray(sources) || (record._isDirty != null && typeof record._isDirty !== 'boolean')) return false;
    if (notes == null || notes === '') return !sources.length && noteCard == null && noteUpdatedAt == null;
    if (typeof notes !== 'string' || !notes.trim() || !Number.isSafeInteger(noteUpdatedAt) || noteUpdatedAt <= 0) return false;
    if (noteCard != null && (!['active','archive'].includes(noteCard.folder)
        || typeof noteCard.pinned !== 'boolean' || !Number.isSafeInteger(noteCard.updatedAt)
        || noteCard.updatedAt <= 0 || Object.keys(noteCard).length !== 3)) return false;
    for (const source of sources) {
        const id = source?.voiceRequestId;
        if (!uid || source?.voiceActorUid !== uid || Object.keys(source).length !== 2
            || typeof id !== 'string' || !UUID.test(id) || seen.has(id)) return false;
        seen.add(id);
    }
    return true;
}

function payload(record) {
    const {_isDirty, ...data} = record;
    return data;
}

// NotesService usa -1 cuando una nota nace sin marcar la asistencia.
function validVersion(r) {
    if (Number.isFinite(r.updatedAt) && r.updatedAt > 0) return true;
    return r.updatedAt === -1 && !!r.notes && r.present === false && r.hoursWorked === 0
        && r.overtimeHours === 0 && r.multiPosition === false && !r.positionAssignments
        && Array.isArray(r.positionHours) && r.positionHours.length === 0;
}

function safeData(value, depth = 0) {
    if (depth > 8) return false;
    if (typeof value === 'string') return !/^\s*(data:|blob:)/i.test(value);
    if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return true;
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.every(v => safeData(v,depth + 1));
    return Object.getPrototypeOf(value) === Object.prototype && Object.entries(value).every(([k,v]) =>
        !/^(audio|audioBlob|fileBase64|blob|transcript|recording)$/i.test(k) && safeData(v,depth + 1));
}

function candidate(rows, day, {projectId, uid}) {
    const seen = new Set();
    const entries = rows.filter(r => r?.kind === 'daily' && r.dateKey === day
        && ['pending','dead'].includes(r.status));
    const row = entries[0];
    if (entries.length !== 1 || row.status !== 'pending' || Object.hasOwn(row,'ownerUid')
        || row.source || !Number.isSafeInteger(row.key) || row.key <= 0
        || !projectId || row.scope?.enabled !== true || row.scope.projectId !== projectId
        || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))
        || new Date(day).toISOString().slice(0,10) !== day) return null;
    const records = Object.entries(row.records || {});
    if (!records.length || records.length > 50 || !records.every(([key,r]) =>
        r?.date === day && r.projectId === projectId && r.deletedAt == null && !r.deleted
        && typeof r.employeeId === 'string' && /^[\w-]+$/.test(r.employeeId)
        && key === r.employeeId + '-' + day && validVersion(r) && safeData(r)
        && Number.isFinite(r.hoursWorked) && r.hoursWorked >= 0 && r.hoursWorked <= 24
        && Object.keys(r).every(field => ATTENDANCE_FIELDS.has(field))
        && (r.overtimeHours == null || (Number.isFinite(r.overtimeHours)
            && r.overtimeHours >= 0 && r.overtimeHours <= 24))
        && !r.miniImportAudit && validNote(r,uid,seen))) return null;
    const ids = new Set(records.map(([,r]) => r.employeeId));
    if (rows.some(r => r?.kind === 'delete' && r.entity === 'employee'
        && ['pending','dead'].includes(r.status) && ids.has(String(r.id)))) return null;
    return row;
}

async function matchesLocal(api, row) {
    for (const [key,record] of Object.entries(row.records)) {
        const stored = await api.local(key);
        if (!stored || stored.key !== key) return false;
        const {key: localKey, lastAccessed, recoveryProtected, ...value} = stored;
        if (!same(value,record)) return false;
    }
    return api.valid();
}

export async function reviewLegacy(api) {
    if (!api.valid()) return {days:[]};
    const rows = await api.list();
    const days = [];
    for (const day of new Set(rows.filter(r=>r?.kind === 'daily').map(r=>r.dateKey))) {
        const row = candidate(rows,day,api);
        if (row && await matchesLocal(api,row)) days.push(day);
    }
    return {days:api.valid() ? days.sort() : []};
}

export async function recoverDay(api, day) {
    if (!api.valid()) return 'blocked';
    const row = candidate(await api.list(),day,api);
    if (!row || !await matchesLocal(api,row)) return 'blocked';
    const ids = Object.values(row.records).map(r=>r.employeeId);
    const notes = Object.values(row.records).filter(r => r.notes);
    const voiceCount = notes.filter(r => r.voiceNoteRequests?.length).length;
    const verifyCount = notes.length - voiceCount;
    if (!await api.confirm({day,count:ids.length,projectId:api.projectId,voiceCount,verifyCount})) return 'cancelled';
    const unchanged = async () => api.valid() && same(row,candidate(await api.list(),day,api))
        && await matchesLocal(api,row);
    if (!await unchanged()) return 'stale';

    const outcome = await api.transaction(async ({project,employee,cloud,write}) => {
        if (!api.valid() || project?.id !== api.projectId || project.status !== 'active'
            || project.mergedIntoId || project.deletionRequestedAt != null || project.deletedAt != null || project.deleted) return 'blocked';
        if (!cloud?.records || typeof cloud.records !== 'object' || Array.isArray(cloud.records)
            || cloud.deletedAt != null || cloud.deleted || (cloud.date != null && cloud.date !== day)) return 'conflict';
        const missing = {};
        for (const [key,record] of Object.entries(row.records)) {
            const id = record.employeeId;
            const person = employee(id);
            if (person?.id !== id || person.projectId !== api.projectId || person.deletedAt != null
                || person.mergedIntoId || person.deleted || person.isDeleted || person.active === false) return 'blocked';
            if (Object.entries(cloud.records).some(([k,r]) => k !== key &&
                (k === id+'_'+day || r?.employeeId === id))) return 'conflict';
            const requests = new Set(record.voiceNoteRequests?.map(source => source.voiceRequestId));
            if (requests.size && Object.entries(cloud.records).some(([k,r]) => k !== key
                && Array.isArray(r?.voiceNoteRequests) && r.voiceNoteRequests.some(source =>
                    source?.voiceActorUid === api.uid && requests.has(source.voiceRequestId)))) return 'conflict';
            if (!Object.hasOwn(cloud.records,key)) {
                if (record.notes && !requests.size) return 'unverified';
                missing[key] = payload(record);
            } else if (!same(cloud.records[key],record) && !same(cloud.records[key],payload(record))) {
                return 'conflict';
            }
        }
        // Firestore puede repetir el callback tras una edición concurrente.
        if (!await unchanged() || !api.valid()) return 'stale';
        if (!Object.keys(missing).length) return 'matched';
        write(missing);
        return 'recovered';
    }, day, ids);
    if (!['recovered','matched'].includes(outcome)) return outcome;
    if (!await unchanged()) return 'stale';
    return await api.finish(current => api.valid() && same(current,row),row.key) ? outcome : 'stale';
}
