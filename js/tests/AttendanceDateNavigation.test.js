const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const block = source.slice(source.indexOf('let attendanceDatePending = false;'),
    source.indexOf('window.changeDate = async (days) => navigateAttendanceDate'));

function setup({ cached = false, deferRender = false } = {}) {
    const state = { selectedDate: '2026-12-11', activeTab: 'attendance', viewMode: 'day',
        attendanceDetailPanelTab: 'calendar', attendanceDetailCalendarMonth: new Date(2026, 11, 1) };
    let scope = { projectId: 'A' };
    const split = document.createElement('div');
    split.className = 'attendance-split';
    document.body.appendChild(split);
    let onRender;
    const save = jest.fn(), update = jest.fn();
    const render = jest.fn(() => { if (!deferRender) onRender?.(); });
    let finish;
    const ensure = jest.fn(() => new Promise(resolve => { finish = resolve; }));
    const deps = {
        state, document, window: { updateAttendanceSubscription: update },
        eventBus: { once: (_, fn) => { onRender = fn; } },
        auth: { currentUser: { uid: 'U' } }, peekEntityScope: () => scope,
        selectedAttendanceRange: date => ({ date }), isSelectedAttendanceRangeCached: () => cached,
        _ensureSelectedAttendanceRange: ensure, stateManager: { batchSetState: callback => callback() },
        saveApplicationData: save, render
    };
    const navigate = new Function(...Object.keys(deps), block + '\nreturn navigateAttendanceDate;')(...Object.values(deps));
    return { state, split, save, render, update, ensure, navigate, finish: value => finish(value),
        changeScope: () => { scope = { projectId: 'B' }; }, finishRender: () => onRender() };
}

afterEach(() => { document.body.replaceChildren(); });

test.each([true, false])('date navigation never queues an IndexedDB dataset save (cached=%s)', async cached => {
    const x = setup({ cached });
    x.state.useIndexedDB = true;
    const pending = x.navigate('2026-12-10');
    x.finish(true);
    await pending;
    expect(x.state.selectedDate).toBe('2026-12-10');
    expect(x.save).not.toHaveBeenCalled();
    expect(x.update).toHaveBeenCalledTimes(1);
    expect(x.render).toHaveBeenCalledTimes(1);
});

test('daily navigation keeps the live month listener and rotates it only at a month boundary', () => {
    const start = source.indexOf('let subscribedRange = null;');
    const end = source.indexOf('// Iniciar primera suscripción', start);
    const state = { selectedDate: new Date(2026, 11, 10), _currentSubRange: '2026-11-01_2027-01-31' };
    const client = {};
    const stop = jest.fn();
    const subscribeToAttendanceZonal = jest.fn(() => stop);
    const key = date => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
    const init = new Function('window', 'state', 'FirebaseService', 'getDateKey', '_isCurrentAuthCallback', source.slice(start, end));
    init(client, state, { subscribeToAttendanceZonal }, key, () => true);
    client.updateAttendanceSubscription();
    state.selectedDate = new Date(2026, 11, 11);
    client.updateAttendanceSubscription();
    expect(subscribeToAttendanceZonal).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    state.selectedDate = new Date(2027, 0, 1);
    client.updateAttendanceSubscription();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(subscribeToAttendanceZonal).toHaveBeenCalledTimes(2);
    expect(state._currentSubRange).toBe('2026-12-01_2027-02-28');
});

test('cached date does not show a loading status or disable controls', async () => {
    const x = setup({ cached: true });
    const pending = x.navigate('2026-12-10');
    expect(document.querySelector('#attendance-date-status')).toBeNull();
    expect(x.split.inert).toBeFalsy();
    x.finish(true);
    await pending;
    expect(x.state.selectedDate).toBe('2026-12-10');
    expect(x.save).toHaveBeenCalledTimes(1);
    expect(x.render).toHaveBeenCalledTimes(1);
});

test('cold date leaves original records visible but inert until range is complete', async () => {
    const x = setup();
    const pending = x.navigate('2026-12-10');
    expect(x.split.inert).toBe(true);
    expect(document.querySelector('[role=status]').textContent).toContain('Cargando');
    expect(x.state.selectedDate).toBe('2026-12-11');
    await x.navigate('2026-12-09');
    expect(x.ensure).toHaveBeenCalledTimes(1);
    x.finish(true);
    await pending;
    expect(x.state.selectedDate).toBe('2026-12-10');
    expect(x.split.inert).toBe(false);
    expect(document.querySelector('#attendance-date-status')).toBeNull();
});

test.each([false, true])('failed or stale scope never commits a date (scope changed=%s)', async changedScope => {
    const x = setup();
    const pending = x.navigate('2026-12-10');
    if (changedScope) x.changeScope();
    x.finish(changedScope);
    await pending;
    expect(x.state.selectedDate).toBe('2026-12-11');
    expect(x.save).not.toHaveBeenCalled();
    expect(x.render).not.toHaveBeenCalled();
    expect(x.split.inert).toBe(false);
});

test.each([false, true])('detail calendar commits month and hours view only after range success=%s', async success => {
    const x = setup();
    const next = new Date(2026, 10, 30);
    const pending = x.navigate(next, { detail: true });
    expect(x.state.attendanceDetailPanelTab).toBe('calendar');
    expect(x.state.selectedDate).toBe('2026-12-11');
    x.finish(success);
    await pending;
    expect(x.state.attendanceDetailPanelTab).toBe(success ? 'hours' : 'calendar');
    expect(x.state.attendanceDetailCalendarMonth).toEqual(new Date(2026, success ? 10 : 11, 1));
    expect(x.state.selectedDate).toEqual(success ? next : '2026-12-11');
});

test('detail calendar discards a resolved range after switching project', async () => {
    const x = setup();
    const pending = x.navigate(new Date(2026, 10, 30), { detail: true });
    x.changeScope();
    x.finish(true);
    await pending;
    expect(x.state.attendanceDetailPanelTab).toBe('calendar');
    expect(x.state.selectedDate).toBe('2026-12-11');
    expect(x.save).not.toHaveBeenCalled();
});

test.each([false, true])('controls stay inert until the scheduled DOM render completes (cached=%s)', async cached => {
    const x = setup({ cached, deferRender: true });
    const pending = x.navigate('2026-12-10');
    x.finish(true);
    await Promise.resolve();
    expect(x.state.selectedDate).toBe('2026-12-10');
    expect(x.split.inert).toBe(true);
    expect(Boolean(document.querySelector('#attendance-date-status'))).toBe(!cached);
    await x.navigate('2026-12-09');
    expect(x.ensure).toHaveBeenCalledTimes(1);
    x.finishRender();
    await pending;
    expect(x.split.inert).toBe(false);
    expect(document.querySelector('#attendance-date-status')).toBeNull();
});
