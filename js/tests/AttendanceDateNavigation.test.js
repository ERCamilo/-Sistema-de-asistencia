const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const block = source.slice(source.indexOf('let attendanceDatePending = false;'),
    source.indexOf('window.changeDate = async (days) => navigateAttendanceDate'));

function setup({ cached = false, deferRender = false, renderFailures = 0, viewMode = 'day' } = {}) {
    const state = { selectedDate: '2026-12-11', activeTab: 'attendance', viewMode, attendanceWeekSpan: '1', isScrolled: true,
        attendanceDetailPanelTab: 'calendar', attendanceDetailCalendarMonth: new Date(2026, 11, 1) };
    let scope = { projectId: 'A' };
    const split = document.createElement('div');
    split.setAttribute('data-attendance-surface', '');
    document.body.appendChild(split);
    const listeners = new Map();
    const emit = (event, value) => [...(listeners.get(event) || [])].forEach(fn => fn(value));
    const bus = { on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(fn);
        return () => listeners.get(event).delete(fn);
    } };
    const toast = jest.fn();
    const save = jest.fn(), update = jest.fn();
    const render = jest.fn(() => {
        if (deferRender) return;
        if (renderFailures > 0) {
            renderFailures -= 1;
            emit('render:error', new Error('fallo simulado del render'));
        } else emit('render:complete');
    });
    let finish;
    const ensure = jest.fn(() => new Promise(resolve => { finish = resolve; }));
    const deps = {
        state, document, window: { updateAttendanceSubscription: update },
        eventBus: bus, getDateKey: date => date instanceof Date ? date.toISOString().slice(0, 10) : date,
        attendanceSubscriptionContext: () => 'session-and-dataset', showNotification: toast,
        auth: { currentUser: { uid: 'U' } }, peekEntityScope: () => scope,
        selectedAttendanceRange: (date, selection) => ({ date, startDate: '2026-12-10', endDate: '2026-12-12', ...selection }), isSelectedAttendanceRangeCached: () => cached,
        _ensureSelectedAttendanceRange: ensure, stateManager: { batchSetState: callback => callback(), silentSetState: updates => Object.assign(state, updates) },
        saveApplicationData: save, render
    };
    const { navigateAttendanceDate: navigate, finishAttendanceDateRecovery } = new Function(...Object.keys(deps), block + '\nreturn { navigateAttendanceDate, finishAttendanceDateRecovery };')(...Object.values(deps));
    bus.on('render:complete', finishAttendanceDateRecovery);
    return { state, split, save, render, update, ensure, navigate, toast, listeners, finish: value => finish(value),
        changeScope: () => { scope = { projectId: 'B' }; }, finishRender: () => emit('render:complete') };
}

afterEach(() => { document.body.replaceChildren(); });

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


test('one failed render rolls back all date fields and lets the next date change succeed', async () => {
    const x = setup({ renderFailures: 1 });
    const previous = { ...x.state };
    const next = new Date(2026, 10, 30);
    const pending = x.navigate(next, { closePicker: true, today: true, detail: true });
    x.finish(true);
    await pending;
    expect(x.state).toEqual(previous);
    expect(x.save).not.toHaveBeenCalled();
    expect(x.update).not.toHaveBeenCalled();
    expect(x.split.inert).toBe(false);
    expect(x.listeners.get('render:error').size).toBe(0);
    const retry = x.navigate(next);
    x.finish(true);
    await retry;
    expect(x.state.selectedDate).toEqual(next);
    expect(x.save).toHaveBeenCalledTimes(1);
});

test('a persistent render failure keeps stale controls protected until Reintentar vista succeeds', async () => {
    const x = setup({ renderFailures: 2 });
    const pending = x.navigate('2026-12-10');
    x.finish(true);
    await pending;
    expect(x.state.selectedDate).toBe('2026-12-11');
    expect(x.split.inert).toBe(true);
    expect(x.save).not.toHaveBeenCalled();
    const retry = document.querySelector('.attendance-date-recovery button');
    expect(retry.textContent).toBe('Reintentar vista');
    retry.click();
    expect(x.split.inert).toBe(false);
    expect(document.querySelector('.attendance-date-recovery')).toBeNull();
});

test('a render that never settles releases its listeners and restores the date after a bounded wait', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
        const x = setup({ deferRender: true });
        const pending = x.navigate('2026-12-10');
        x.finish(true);
        await jest.advanceTimersByTimeAsync(8000);
        expect(x.state.selectedDate).toBe('2026-12-11');
        expect(x.save).not.toHaveBeenCalled();
        expect(x.split.inert).toBe(true);
        x.finishRender();
        await pending;
        expect(x.split.inert).toBe(false);
        expect(x.listeners.get('render:error').size).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});


test('calculating the next date does not mutate the initial Date object before loading', () => {
    const { DateUtils, getDateKey } = require('../modules/utils/DateUtils.js');
    const initial = new Date(2026, 11, 12, 15);
    const state = { selectedDate: initial, viewMode: 'day' };
    const start = source.indexOf('function resolveNextAttendanceDate(');
    const end = source.indexOf('let attendanceDatePending', start);
    const nextDate = new Function('state', 'DateUtils', 'getDateKey',
        source.slice(start, end) + '\nreturn resolveNextAttendanceDate(-1);')(state, DateUtils, getDateKey);
    expect(nextDate).toBe('2026-12-11');
    expect(getDateKey(initial)).toBe('2026-12-12');
});


test.each([
    ['day', { viewMode: 'week' }, true],
    ['week', { viewMode: 'day' }, true],
    ['week', { attendanceWeekSpan: '3' }, true],
    ['day', { viewMode: 'week' }, false],
    ['week', { attendanceWeekSpan: '3' }, false]
])('validates the destination before publishing the mode or span (%s to %j)', async (viewMode, options, loaded) => {
    const x = setup({ viewMode });
    const previous = { ...x.state };
    const pending = x.navigate(previous.selectedDate, options);
    expect(x.state).toEqual(previous);
    expect(x.save).not.toHaveBeenCalled();
    expect(x.ensure).toHaveBeenCalledWith(expect.objectContaining({ date: previous.selectedDate, viewMode, attendanceWeekSpan: '1', ...options }), expect.any(Function));
    await x.navigate(previous.selectedDate, { attendanceWeekSpan: '2' });
    expect(x.ensure).toHaveBeenCalledTimes(1);
    x.finish(loaded);
    await pending;
    expect(x.state).toEqual(loaded ? { ...previous, ...options, isScrolled: options.viewMode ? false : previous.isScrolled } : previous);
    expect(x.save).toHaveBeenCalledTimes(loaded ? 1 : 0);
    expect(x.update).toHaveBeenCalledTimes(loaded ? 1 : 0);
});

test('a failed weekly transition restores its span and locks the contextual actions until retry', async () => {
    const x = setup({ viewMode: 'week', renderFailures: 2 });
    const menu = document.createElement('div');
    menu.classList.add('context-menu');
    document.body.append(menu);
    const pending = x.navigate(x.state.selectedDate, { attendanceWeekSpan: '3' });
    expect(menu.inert).toBe(true);
    x.finish(true);
    await pending;
    expect(x.state.attendanceWeekSpan).toBe('1');
    expect(x.split.getAttribute('aria-busy')).toBe('true');
    expect(menu.inert).toBe(true);
    expect(x.save).not.toHaveBeenCalled();
    document.querySelector('.attendance-date-recovery button').click();
    expect(menu.inert).toBe(false);
    expect(x.split.getAttribute('aria-busy')).toBe('false');
});
