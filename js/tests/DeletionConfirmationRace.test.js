import { state, stateManager } from '../modules/core/AppState.js';
import { Modal } from '../modules/components/Modal.js';
import { deletePosition } from '../modules/features/employees/PositionsList.js';
import { deleteEmployeeHandler } from '../modules/features/employees/EmployeesList.js';
import { advanceDatasetEpoch, clearPendingCloudPositionDeletes, getPendingCloudPositionDeletes } from '../modules/services/PersistenceService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { replaceEntityScope, peekEntityScope } from '../modules/features/projects/EntityProjectScope.js';
import indexedDB from '../modules/services/IndexedDBService.js';
import FirebaseService from '../modules/services/FirebaseService.js';
import { auth } from '../modules/data/firebase.js';

const pos = { id: 'pos-race', name: 'Histórico', active: false };
const emp = { id: 'emp-race', name: 'Empleado', active: false, lastStatusChange: '2020-01-01', positions: [], loans: [] };
const key = 'emp-race-2024-01-12';
const rec = { key, date: '2024-01-12', employeeId: emp.id, present: true, selectedPosition: pos.id,
    hoursWorked: 10, overtimeHours: 2, notes: 'Nota protegida', updatedAt: 123 };
let snapshot, dialogs, outbox, alert;
beforeEach(() => {
    snapshot = { positions: state.positions, employees: state.employees, attendance: state.attendance,
        scope: peekEntityScope(), user: auth.currentUser, isDataLoaded: state.isDataLoaded };
    stateManager.silentSetState({ positions: [{...pos}], employees: [{...emp}], attendance: {}, isDataLoaded: false });
    auth.currentUser = null;
    indexedDB.getAttendanceByDateRange.mockReset().mockResolvedValue([]);
    FirebaseService.getAttendanceRange.mockReset().mockResolvedValue({});
    clearPendingCloudPositionDeletes();
    dialogs = [];
    jest.spyOn(Modal, 'confirm').mockImplementation(options => { dialogs.push(options); return Promise.resolve(false); });
    alert = jest.spyOn(Modal, 'alert').mockResolvedValue();
    outbox = jest.spyOn(MainSyncStore, 'enqueueDelete').mockResolvedValue();
});
afterEach(() => {
    jest.restoreAllMocks();
    stateManager.silentSetState({ positions: snapshot.positions, employees: snapshot.employees,
        attendance: snapshot.attendance, isDataLoaded: snapshot.isDataLoaded });
    replaceEntityScope(snapshot.scope);
    auth.currentUser = snapshot.user;
    clearPendingCloudPositionDeletes();
});
const latest = () => dialogs.at(-1);
const positionExists = () => state.positions.some(p => p.id === pos.id);
const employeeExists = () => state.employees.some(e => e.id === emp.id);
function intact() {
    expect(positionExists()).toBe(true);
    expect(getPendingCloudPositionDeletes()).not.toContain(pos.id);
    expect(outbox).not.toHaveBeenCalled();
}

test.each(['memory', 'durable', 'remote'])('position confirmation blocks a new %s reference', async source => {
    if (source === 'remote') auth.currentUser = { uid: 'A' };
    await deletePosition(pos.id);
    const confirm = latest().onConfirm;
    if (source === 'memory') stateManager.silentSetState({attendance:{[key]:rec}});
    if (source === 'durable') indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([rec]);
    if (source === 'remote') FirebaseService.getAttendanceRange.mockResolvedValueOnce({[key]:rec});
    await confirm();
    intact();
    expect(state.attendance[key]).toMatchObject(rec);
    expect(latest().type).toBe('warning');
});
test.each(['reactivated', 'assigned', 'local failure', 'remote failure', 'account', 'project', 'epoch'])(
    'position confirmation blocks %s', async scenario => {
        if (scenario === 'remote failure' || scenario === 'account') auth.currentUser = {uid:'A'};
        await deletePosition(pos.id);
        const confirm = latest().onConfirm;
        if (scenario === 'reactivated') state.positions[0].active = true;
        if (scenario === 'assigned') state.employees[0].positions = [pos.id];
        if (scenario === 'local failure') indexedDB.getAttendanceByDateRange.mockRejectedValueOnce(Error('local failure'));
        if (scenario === 'remote failure') FirebaseService.getAttendanceRange.mockRejectedValueOnce(Error('remote failure'));
        if (scenario === 'account') auth.currentUser = {uid:'B'};
        if (scenario === 'project') replaceEntityScope({enabled:true,projectId:'B',defaultProjectId:'A'});
        if (scenario === 'epoch') advanceDatasetEpoch();
        await confirm();
        intact();
    }
);
test('a position confirmation is consumed only once and valid empty history still permits deletion', async () => {
    await deletePosition(pos.id);
    const confirm = latest().onConfirm;
    await Promise.all([confirm(),confirm()]);
    expect(positionExists()).toBe(false);
    expect(outbox.mock.calls.filter(c=>c[0]==='position'&&c[1]===pos.id)).toHaveLength(1);
    expect(indexedDB.getAttendanceByDateRange).toHaveBeenCalledTimes(2);
});
test('change of account during an awaited history read cancels deletion', async () => {
    auth.currentUser={uid:'A'};
    await deletePosition(pos.id);
    let resolve;
    indexedDB.getAttendanceByDateRange.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const pending=latest().onConfirm();
    auth.currentUser={uid:'B'};
    resolve([]);
    await pending;
    intact();
});
test('employee confirmation rejects newly arrived attendance instead of reusing the paid-period declaration', async () => {
    await deleteEmployeeHandler(emp.id);
    indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([rec]);
    await latest().onConfirm();
    expect(employeeExists()).toBe(true);
    expect(outbox).not.toHaveBeenCalled();
    expect(state.attendance[key]).toMatchObject(rec);
    expect(alert).toHaveBeenCalled();
});
test('employee confirmation blocks if the second history read fails', async () => {
    await deleteEmployeeHandler(emp.id);
    indexedDB.getAttendanceByDateRange.mockRejectedValueOnce(Error('local failure'));
    await latest().onConfirm();
    expect(employeeExists()).toBe(true);
    expect(outbox).not.toHaveBeenCalled();
    expect(latest().confirmText).toBe('Reintentar verificación');
});
test.each(['edited','new','read failure','unchanged'])('history purge revalidates consent: %s', async scenario => {
    indexedDB.getAttendanceByDateRange.mockResolvedValue([rec]);
    await deleteEmployeeHandler(emp.id);
    await latest().onConfirm();
    expect(employeeExists()).toBe(false);
    const purge = latest().onConfirm;
    expect(latest().confirmText).toBe('Sí, eliminar historial');
    if (scenario==='edited') indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([{...rec,notes:'Nueva nota',updatedAt:999}]);
    if (scenario==='new') indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([rec,{...rec,key:'emp-race-2024-01-13',date:'2024-01-13'}]);
    if (scenario==='read failure') indexedDB.getAttendanceByDateRange.mockRejectedValueOnce(Error('local failure'));
    await purge();
    if (scenario==='unchanged') expect(state.attendance[key].deletedAt).toBeDefined();
    else expect(state.attendance[key].deletedAt).toBeUndefined();
});

test('canceling the separate history purge never tombstones attendance', async () => {
    indexedDB.getAttendanceByDateRange.mockResolvedValue([rec]);
    await deleteEmployeeHandler(emp.id);
    await latest().onConfirm();
    expect(employeeExists()).toBe(false);
    expect(latest().cancelText).toBe('No, conservar historial');
    // Closing the modal does not invoke its onConfirm callback.
    latest().onCancel?.();
    expect(state.attendance[key]).toMatchObject(rec);
    expect(state.attendance[key].deletedAt).toBeUndefined();
});
