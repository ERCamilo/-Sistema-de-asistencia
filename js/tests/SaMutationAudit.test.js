import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { applyMiniAttendancePlan } from '../modules/features/attendance/MiniAttendanceImportService.js';
import { configureSaAuditIdentity, clearSaAuditCandidates, SA_AUDIT_STORE, stageSaAudit, attendanceAuditSnapshot } from '../modules/features/audit/SaMutationAudit.js';
import { approveSaAuditBinding, flushSaAuditOutbox, resolveAuditBinding } from '../modules/features/audit/SaAuditTransport.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const scope = { enabled: true, projectId: 'obra', defaultProjectId: 'obra' };
const date = '2026-12-20';
const key = 'EMP1-' + date;
const base = { key, projectId: 'obra', employeeId: 'EMP1', date, present: true, hoursWorked: 5, overtimeHours: 0, updatedAt: 1 };
// Deliberate legitimate metadata collision with private numeric fixture values.
const auditDeviceId = '9bbc816e7c44d1856999a2f554443a500';
beforeAll(() => localStorage.setItem('asistencia_audit_installation_id', auditDeviceId));
afterAll(() => localStorage.removeItem('asistencia_audit_installation_id'));
let user, db;
const pending = () => db.getAll(SA_AUDIT_STORE);
beforeEach(async () => {
    clearSaAuditCandidates();
    replaceEntityScope(scope);
    user = { uid: 'uid-ed', displayName: 'Pedro' };
    configureSaAuditIdentity(() => user);
    db = new IndexedDBService('sa-audit-' + Math.random());
    await db.init();
});
afterEach(() => { db.db.close(); clearSaAuditCandidates(); resetEntityScope(); configureSaAuditIdentity(() => null); });

test('v23 persists only genuine local committed changes, not remote replay', async () => {
    expect(db.db.version).toBe(23);
    await db.batchUpdate('attendance', [base]); // seed without a local intent
    const changed = { ...base, hoursWorked: 8, overtimeHours: 2, updatedAt: 2, notes: 'private', salary: 100 };
    stageSaAudit('attendance', changed);
    await db.batchUpdate('attendance', [changed]);
    const events = await pending();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'sa', eventType: 'attendance.edit', projectId: 'obra', actor: { uid: 'uid-ed', name: 'Pedro' },
        before: { normalHours: 5, extraHours: 0 }, after: { normalHours: 8, extraHours: 2, totalHours: 10 } });
    expect(JSON.stringify(events)).not.toMatch(/private|salary/);
    await db.batchUpdate('attendance', [changed]);
    await db.batchUpdate('attendance', [{ ...changed, hoursWorked: 7, updatedAt: 3 }]); // inbound
    expect(await pending()).toHaveLength(1);
});

test('device stable and absence distinct from cleared; no email identity leakage', async () => {
    user.displayName = 'pedro@example.com';
    const absent = { ...base, present: false, hoursWorked: 0, updatedAt: 2 };
    stageSaAudit('attendance', absent);
    await db.batchUpdate('attendance', [absent]);
    const cleared = { ...absent, deletedAt: 3, updatedAt: 3 };
    stageSaAudit('attendance', cleared);
    await db.batchUpdate('attendance', [cleared]);
    const events = await pending();
    expect(events.map(e => e.eventType).sort()).toEqual(['attendance.absent', 'attendance.clear']);
    expect(events.every(e => e.actor.name === null && e.device.id === events[0].device.id)).toBe(true);
    expect(events.find(e => e.eventType === 'attendance.clear').after.status).toBe('unmarked');
    expect(attendanceAuditSnapshot({ ...base, positionHours: [{ hours: 8, overtimeHours: 3 }] }).totalHours).toBe(11);
});

test('new employee, edit, and pause snapshots exclude email, phone, loan, payroll data', async () => {
    const emp = { id: 'EMP1', projectId: 'obra', name: 'Ana', number: '001', active: true,
        positions: ['p1'], positionAssignments: { p1: { workLeaderId: 'l1', payerLeaderId: 'secretpayer', hourlyRate: 500 } },
        updatedAt: 1, email: 'ana@example.com', phone: '999', loans: ['secretloan'] };
    stageSaAudit('employees', emp);
    await db.batchUpdate('employees', [emp]);
    const next = { ...emp, active: false, updatedAt: 2 };
    stageSaAudit('employees', next);
    await db.batchUpdate('employees', [next]);
    const events = await pending();
    expect(events.map(e => e.eventType).sort()).toEqual(['employee.create','employee.pause']);
    const employeeSnapshot = { name: 'Ana', number: '001', position: 'p1', leader: 'l1', paused: false, projectId: 'obra' };
    const assertPrivateFieldsExcluded = event => {
        const paused = event.eventType === 'employee.pause';
        // Compare the complete persisted shape, including both snapshots and
        // nested metadata. Numeric fragments in opaque IDs/timestamps are
        // permitted; unexpected fields or changed business values are not.
        expect(event).toStrictEqual({
            schemaVersion: 1,
            eventId: expect.stringMatching(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i),
            source: 'sa',
            eventType: paused ? 'employee.pause' : 'employee.create',
            projectId: 'obra',
            employeeId: 'EMP1',
            date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
            occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
            actor: { uid: 'uid-ed', name: 'Pedro' },
            device: { id: auditDeviceId, alias: null },
            before: paused ? employeeSnapshot : null,
            after: { ...employeeSnapshot, paused }
        });
    };
    events.forEach(assertPrivateFieldsExcluded);
    // Negative controls: the structural check rejects actual leaks in
    // either employee snapshot, in metadata, and in an otherwise valid field.
    const paused = events.find(event => event.eventType === 'employee.pause');
    for (const leaked of [
        { ...paused, after: { ...paused.after, email: emp.email } },
        { ...paused, before: { ...paused.before, phone: emp.phone } },
        { ...paused, after: { ...paused.after, loans: emp.loans } },
        { ...paused, before: { ...paused.before, positionAssignments: emp.positionAssignments } },
        { ...paused, after: { ...paused.after, leader: 'secretpayer' } },
        { ...paused, after: { ...paused.after, hourlyRate: 500 } },
        { ...paused, actor: { ...paused.actor, email: emp.email } },
        { ...paused, phone: emp.phone }
    ]) expect(() => assertPrivateFieldsExcluded(leaked)).toThrow();
});

test('auth switch, other worksite, and no-op do not create falsely attributed events', async () => {
    await db.batchUpdate('attendance', [base]);
    const changed = { ...base, hoursWorked: 8, updatedAt: 2 };
    stageSaAudit('attendance', changed);
    user = { uid: 'other', displayName: 'Other' };
    await db.batchUpdate('attendance', [changed]); // not the actor who staged it
    stageSaAudit('attendance', { ...changed, updatedAt: 3 });
    await db.batchUpdate('attendance', [{ ...changed, updatedAt: 3 }]);
    const foreign = { ...changed, projectId: 'foreign', updatedAt: 4 };
    stageSaAudit('attendance', foreign);
    await db.batchUpdate('attendance', [foreign]);
    expect(await pending()).toEqual([]);
});

test('a transaction failure rolls back event and attendance together', async () => {
    await db.batchUpdate('attendance', [base]);
    const next = { ...base, hoursWorked: 8, updatedAt: 2 };
    stageSaAudit('attendance', next);
    // Unique employee/date index rejects duplicate key; audit cannot survive.
    await expect(db.batchUpdate('attendance', [next, { ...next, key: 'duplicate' }])).rejects.toBeTruthy();
    expect(await pending()).toEqual([]);
    expect(await db.get('attendance', key)).toMatchObject({ hoursWorked: 5 });
    await db.batchUpdate('attendance', [next]);
    expect(await pending()).toHaveLength(1);
});

test('real Mini/Excel apply entrypoint stages a durable import, with no duplicate on re-save', async () => {
    await db.batchUpdate('attendance', [base]);
    const state = { attendance: { [key]: base }, employees: [], settings: {} };
    const next = { ...base, hoursWorked: 8, overtimeHours: 1, selectedPosition: 'p1',
        positionHours: [{ positionId: 'p1', hours: 8, overtimeHours: 1 }], multiPosition: false };
    const plan = { date, draftRevision: 1, conflictRevision: 1, writes: [{ key, record: next }], keptKeys: [] };
    const deps = { state, batchSetState: cb => cb(state), invalidateEmployeeStats: () => {}, buildAttendanceIndex: () => {},
        stampAttendanceWrite: (record, now) => ({ ...record, updatedAt: now }),
        saveApplicationData: async () => { await db.batchUpdate('attendance', Object.values(state.attendance)); return { localOk: true }; } };
    await applyMiniAttendancePlan(plan, { now: 5, confirmLocalSave: true, deps });
    expect(await pending()).toEqual([expect.objectContaining({ eventType: 'attendance.import', before: expect.objectContaining({ totalHours: 5 }), after: expect.objectContaining({ totalHours: 9 }) })]);
    await db.batchUpdate('attendance', Object.values(state.attendance));
    expect(await pending()).toHaveLength(1);
});

test('transport requires uniquely linked origin, only sends current account and retires acknowledged IDs', async () => {
    const record = { ...base, updatedAt: 2 };
    stageSaAudit('attendance', record);
    await db.batchUpdate('attendance', [record]);
    const first = (await pending())[0];
    const second = { ...record, hoursWorked: 6, updatedAt: 3 };
    stageSaAudit('attendance', second);
    await db.batchUpdate('attendance', [second]);
    const api = { me: jest.fn(async () => ({ proyectos: [{ sa_project_id: 'remote', origenes: ['obra'], rol: 'admin' }] })),
        request: jest.fn(async () => ({ accepted: [first.eventId, 'not-sent'] })) };
    const options = { dbService: db, api, projectId: 'obra', getUser: () => user };
    expect(resolveAuditBinding([{ sa_project_id:'remote', origenes:['obra','copy'], rol:'admin' }],'obra')).toBeNull();
    // Merely linking the worksite does not approve sending pre-link records.
    await expect(flushSaAuditOutbox(options)).resolves.toEqual({ sent: 0, status: 'empty' });
    expect(api.request).not.toHaveBeenCalled();
    const eventIds = (await pending()).map(row => row.eventId);
    await expect(approveSaAuditBinding({ ...options, canonicalProjectId: 'remote', eventIds })).resolves.toEqual({ bound: 2 });
    await expect(flushSaAuditOutbox(options)).resolves.toEqual({ sent: 1, status: 'pending' });
    expect(api.request).toHaveBeenCalledWith('append_audit_events', expect.objectContaining({ sa_project_id: 'remote', events: expect.any(Array) }), { signal: undefined });
    expect(await pending()).toHaveLength(1);
    api.request.mockRejectedValue(new Error('offline'));
    await expect(flushSaAuditOutbox(options)).resolves.toEqual({ sent: 0, status: 'pending' });
    expect(await pending()).toHaveLength(1);
    api.me.mockResolvedValue({ proyectos: [{ sa_project_id: 'different', origenes: ['obra'], rol:'admin' }] });
    api.request.mockClear();
    await expect(approveSaAuditBinding({ ...options, canonicalProjectId: 'different', eventIds })).resolves.toEqual({ bound: 0 });
    await expect(flushSaAuditOutbox(options)).resolves.toEqual({ sent: 0, status: 'empty' });
    expect(api.request).not.toHaveBeenCalled();
    user = { uid: 'other' };
    api.request.mockClear();
    await expect(flushSaAuditOutbox(options)).resolves.toEqual({ sent: 0, status: 'empty' });
    expect(api.request).not.toHaveBeenCalled();
});

test('upgrade v22 to v23 creates an isolated queue without changing existing attendance', async () => {
    const name = 'sa-audit-upgrade-' + Math.random();
    await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 22);
        request.onupgradeneeded = () => request.result.createObjectStore('attendance', { keyPath: 'key' }).put(base);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => { request.result.close(); resolve(); };
    });
    const upgraded = new IndexedDBService(name);
    await upgraded.init();
    expect(upgraded.db.version).toBe(23);
    expect(upgraded.db.objectStoreNames.contains(SA_AUDIT_STORE)).toBe(true);
    expect(await upgraded.get('attendance', key)).toEqual(base);
    const next = { ...base, updatedAt: 2, hoursWorked: 8 };
    stageSaAudit('attendance', next);
    await upgraded.batchUpdate('attendance', [next]);
    upgraded.db.close();
    const reopened = new IndexedDBService(name);
    await reopened.init();
    expect(await reopened.get('attendance', key)).toMatchObject({ hoursWorked: 8 });
    expect(await reopened.getAll(SA_AUDIT_STORE)).toHaveLength(1);
    reopened.db.close();
});

test('unlinked or ambiguous project never sends; failed save of import leaves no later audit', async () => {
    const state = { attendance: { [key]: base }, employees: [], settings: {} };
    const record = { ...base, hoursWorked: 6, selectedPosition: 'p1',
        positionHours: [{ positionId: 'p1', hours: 6, overtimeHours: 0 }], multiPosition: false };
    const plan = { date, draftRevision: 1, conflictRevision: 1, writes: [{ key, record }], keptKeys: [] };
    const deps = { state, batchSetState: cb => cb(state), invalidateEmployeeStats: () => {}, buildAttendanceIndex: () => {},
        stampAttendanceWrite: (row, now) => ({ ...row, updatedAt: now }),
        saveApplicationData: async () => ({ localOk: false }) };
    await expect(applyMiniAttendancePlan(plan, { now: 8, confirmLocalSave: true, deps })).rejects.toThrow();
    await db.batchUpdate('attendance', [{ ...record, updatedAt: 8 }]);
    expect(await pending()).toEqual([]);
    const next = { ...record, hoursWorked: 7, positionHours: [{ positionId: 'p1', hours: 7, overtimeHours: 0 }], updatedAt: 9 };
    stageSaAudit('attendance', next);
    await db.batchUpdate('attendance', [next]);
    const api = { me: jest.fn(async () => ({ proyectos: [{ sa_project_id: 'obra', origenes: [], rol:'admin' }] })),
        request: jest.fn() };
    await expect(flushSaAuditOutbox({ dbService: db, api, projectId: 'obra', getUser: () => user })).resolves.toEqual({ sent: 0, status: 'unlinked' });
    expect(api.request).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(1);
});

test('manual check and uncheck execute app.js entrypoint and its own audit wrappers', async () => {
    const fs = require('fs');
    const source = fs.readFileSync('js/app.js','utf8');
    const writer = require('../modules/features/attendance/AttendanceRecordWriter.js');
    const state = { attendance: {}, employees: [{ id:'EMP1', name:'Ana', positions:['p1'], projectId:'obra' }], viewMode:'compact' };
    const { attendanceNoteFields, stampAttendanceWrite: stampBaseAttendanceWrite, tombstoneAttendanceWrite: tombstoneBaseAttendanceWrite } = writer;
    const wrapperStart = source.indexOf('function tombstoneAttendanceWrite(record');
    const wrapperEnd = source.indexOf('// ============================================', wrapperStart);
    const start = source.indexOf('window.toggleAttendance =');
    const end = source.indexOf('function updateCheckboxOnly', start);
    const api = {}, noop = () => {};
    let save;
    new Function('window','state','attendanceNoteFields','getDateKey','getDayHours','getActivePayrollSettings','isDayHoliday',
        'stampBaseAttendanceWrite','tombstoneBaseAttendanceWrite','stageSaAudit','captureAttendancePositionAssignments','UndoManager',
        'invalidateEmployeeStats','buildAttendanceIndex','saveApplicationData','perfMonitor','render',
        source.slice(wrapperStart,wrapperEnd) + source.slice(start,end))(
        api,state,attendanceNoteFields,d=>d,()=>8,()=>({}),()=>false,stampBaseAttendanceWrite,tombstoneBaseAttendanceWrite,stageSaAudit,
        record=>record,{push:noop},noop,noop,()=>{save=db.batchUpdate('attendance', Object.entries(state.attendance).map(([key,row])=>({key,...row})));},{start:noop,end:noop},noop);
    api.toggleAttendance('EMP1', date);
    await save;
    api.toggleAttendance('EMP1', date);
    await save;
    expect((await pending()).map(e=>e.eventType).sort()).toEqual(['attendance.clear','attendance.mark']);
});

test('pause confirmation executes EmployeesList handler, no event before user confirms', async () => {
    const fs = require('fs');
    const source = fs.readFileSync('js/modules/features/employees/EmployeesList.js','utf8');
    const body = source.slice(source.indexOf('export function toggleEmployeeStatus('),source.indexOf('/**\n * 🗑️ Eliminar'));
    const emp = { id:'EMP1', key:'EMP1', projectId:'obra', name:'Ana', number:'1', active:true, updatedAt:1 };
    const state = { employees:[emp] };
    await db.batchUpdate('employees',[emp]);
    let confirm, save;
    const toggle = new Function('state','Modal','icons','escapeHTML','getDateKey','stageSaAudit','saveApplicationData','window','render',
        body.replace('export function','function')+'; return toggleEmployeeStatus;')(
        state,{confirm: options=>{confirm=options.onConfirm;}},{get:()=>''},v=>v,()=>date,stageSaAudit,
        ()=>{save=db.batchUpdate('employees',[emp]);},{},()=>{});
    toggle('EMP1');
    expect(await pending()).toEqual([]);
    confirm();
    await save;
    expect(await pending()).toEqual([expect.objectContaining({eventType:'employee.pause',before:expect.objectContaining({paused:false}),after:expect.objectContaining({paused:true})})]);
});
