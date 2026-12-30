/** @jest-environment jsdom */
import { createDesktopNav } from '../modules/ui/navigation/DesktopNav.js';
import { navSections, navIcon, _resetBottomNavState } from '../modules/ui/navigation/BottomNav.js';
import { setDeveloperMode } from '../modules/ui/settings/DeveloperMode.js';

describe('Desktop navigation shares mobile routes and glyphs', () => {
    let nav, state, changeTab, changeViewMode, openEmpleadosPersonal;
    const root = () => document.querySelector('.app-sidebar');
    const section = id => root().querySelector('[data-dnav-section="'+id+'"]');
    const item = id => root().querySelector('[data-dnav-item="'+id+'"]');
    const draw = () => { document.body.innerHTML = nav.render(state, {activeEmployees: 14, activeLoans: 3, version: '1.7.170', build: '2026.12.04 12:00:00'}); };
    beforeEach(() => {
        localStorage.clear(); _resetBottomNavState();
        state = {activeTab:'attendance', viewMode:'day'};
        changeTab = jest.fn(); changeViewMode = jest.fn(); openEmpleadosPersonal = jest.fn();
        Object.assign(window, {changeTab, changeViewMode, openEmpleadosPersonal});
        nav = createDesktopNav({getState: () => state}); draw();
    });
    afterEach(() => { nav.destroy(); document.body.innerHTML = ''; });
    test('identical groups, labels, SVGs and destinations', () => {
        expect([...root().querySelectorAll('[data-dnav-section]')].map(e=>e.dataset.dnavSection)).toEqual(navSections().map(s=>s.id));
        for (const s of navSections()) {
            expect(section(s.id).querySelector('.sidebar-icon path').getAttribute('d')).toBe(navIcon(s.id).match(/<path d="([^"]+)"/)[1]);
            for (const i of s.items) {
                expect(item(i.id).getAttribute('aria-label')).toBe(i.label);
                expect(item(i.id).querySelector('.sidebar-icon path').getAttribute('d')).toBe(navIcon(i.id).match(/<path d="([^"]+)"/)[1]);
            }
        }
        expect(root().querySelectorAll('.sidebar-panel [aria-current="page"]')).toHaveLength(1);
        expect(item('attendance-day').getAttribute('aria-current')).toBe('page');
    });
    test('switching the second rail does not navigate; hidden panels are inert; item uses canonical route', () => {
        section('personal').click();
        expect(section('personal').getAttribute('aria-expanded')).toBe('true');
        expect(section('asistencia').getAttribute('aria-expanded')).toBe('false');
        expect(item('attendance-week').closest('[inert]')).not.toBeNull();
        item('attendance-week').click(); expect(changeViewMode).not.toHaveBeenCalled();
        expect(changeTab).not.toHaveBeenCalled();
        item('employees').click(); expect(openEmpleadosPersonal).toHaveBeenCalledTimes(1);
        state = {activeTab:'employees',employeeViewMode:'leaders'}; draw();
        expect(item('leaders').getAttribute('aria-current')).toBe('page');
        expect(root().querySelectorAll('.sidebar-panel [aria-current="page"]')).toHaveLength(1);
    });
    test('compact rail persists, clicking group reveals it, selecting week uses mobile route', () => {
        root().querySelector('[data-dnav-toggle]').click();
        expect(root().hasAttribute('data-compact')).toBe(true);
        nav.destroy(); nav=createDesktopNav({getState:()=>state}); draw();
        expect(root().hasAttribute('data-compact')).toBe(true);
        section('asistencia').click();
        expect(root().hasAttribute('data-compact')).toBe(false);
        item('attendance-week').click();
        expect(changeViewMode).toHaveBeenCalledWith('week');
    });
    test('developer-only Tests and active payroll history match mobile', () => {
        expect(item('tests')).toBeNull();
        setDeveloperMode(true); draw(); expect(item('tests')).not.toBeNull();
        state={activeTab:'export',payrollViewMode:'history'};draw();
        expect(section('mas').getAttribute('aria-expanded')).toBe('true');
        expect(item('history').getAttribute('aria-current')).toBe('page');
        expect(item('payroll').getAttribute('aria-current')).toBeNull();
    });
    test('official logo, suggested shortcuts and footer', () => {
        expect(root().querySelector('.sidebar-rail-brand img').getAttribute('src')).toBe('icon.svg');
        expect(root().querySelector('.sidebar-brand-box')).toBeNull();
        expect(root().querySelector('.sidebar-frequent-hint').textContent).toBe('Sugeridas');
        expect([...root().querySelectorAll('[data-dnav-frequent]')].map(el => el.dataset.dnavFrequent)).toEqual(['attendance-day','employees','payroll']);
        expect(root().querySelector('.sidebar-foot-title').textContent).toBe('v1.7.170');
        expect(root().querySelector('.sidebar-foot-sub').textContent).toBe('build 2026.12.04 12:00:00');
        root().querySelector('[data-dnav-frequent="employees"]').click();
        expect(openEmpleadosPersonal).toHaveBeenCalledTimes(1);
    });
    test('only actual screen transitions count; persistence and developer route exclusion', () => {
        const move = next => { state = next; draw(); };
        draw(); draw();
        expect(localStorage.getItem('sa.desktopNav.usage.v1')).toBeNull();
        section('personal').click(); draw();
        expect(localStorage.getItem('sa.desktopNav.usage.v1')).toBeNull();
        move({activeTab:'employees'}); draw();
        move({activeTab:'export',payrollViewMode:'generator'});
        move({activeTab:'employees'});
        move({activeTab:'attendance',viewMode:'week'});
        setDeveloperMode(true); move({activeTab:'settings',settingsActiveTab:'tests'});
        expect(JSON.parse(localStorage.getItem('sa.desktopNav.usage.v1'))).toEqual({employees:2,payroll:1,'attendance-week':1});
        expect(root().querySelector('.sidebar-frequent-hint')).toBeNull();
        expect(root().querySelector('[data-dnav-frequent]').dataset.dnavFrequent).toBe('employees');
        expect(root().querySelectorAll('[data-dnav-frequent]')).toHaveLength(3);
        nav.destroy(); nav = createDesktopNav({getState:()=>state}); draw();
        expect(root().querySelector('[data-dnav-frequent]').dataset.dnavFrequent).toBe('employees');
        expect(root().querySelector('[data-dnav-frequent="tests"]')).toBeNull();
        root().querySelector('[data-dnav-toggle]').click();
        root().querySelector('[data-dnav-frequent="employees"]').click();
        expect(openEmpleadosPersonal).not.toHaveBeenCalled();
    });
    test('invalid local usage is ignored and never creates a route', () => {
        localStorage.setItem('sa.desktopNav.usage.v1', JSON.stringify({employees:2,tests:100,unknown:999,payroll:-1,loans:'20'}));
        nav.destroy(); nav=createDesktopNav({getState:()=>state}); draw();
        expect([...root().querySelectorAll('[data-dnav-frequent]')].map(el=>el.dataset.dnavFrequent)).toEqual(['employees']);
    });
    const pin = (selector, id) => root().querySelector(selector+' [data-dnav-pin="'+id+'"]');
    const pinnedIds = () => [...root().querySelectorAll('[data-dnav-pinned]')].map(el=>el.dataset.dnavPinned);
    const frequentIds = () => [...root().querySelectorAll('[data-dnav-frequent]')].map(el=>el.dataset.dnavFrequent);
    test('pin from frequent and category, keep order, separate actions and avoid duplicates', () => {
        const button = pin('.sidebar-frequent','employees');
        button.focus(); button.click();
        expect(pinnedIds()).toEqual(['employees']);
        expect(frequentIds()).toEqual([]);
        expect(document.activeElement.dataset.dnavPin).toBe('employees');
        expect(document.activeElement.getAttribute('aria-pressed')).toBe('true');
        expect(openEmpleadosPersonal).not.toHaveBeenCalled();
        expect(localStorage.getItem('sa.desktopNav.usage.v1')).toBeNull();
        pin('[data-dnav-panel="asistencia"]','attendance-week').click();
        expect(pinnedIds()).toEqual(['employees','attendance-week']);
        expect(changeViewMode).not.toHaveBeenCalled();
        expect(localStorage.getItem('sa.desktopNav.pinned.v1')).toBe(JSON.stringify(['employees','attendance-week']));
        draw(); expect(pinnedIds()).toEqual(['employees','attendance-week']);
        root().querySelector('[data-dnav-pinned="employees"]').click();
        expect(openEmpleadosPersonal).toHaveBeenCalledTimes(1);
    });
    test('max three, explicit feedback, unpin from either location and persistence', () => {
        pin('.sidebar-frequent','employees').click();
        expect(frequentIds()).toEqual([]);
        section('finanzas').click();
        pin('[data-dnav-panel="finanzas"]','payroll').click();
        section('asistencia').click();
        pin('[data-dnav-panel="asistencia"]','attendance-day').click();
        pin('[data-dnav-panel="asistencia"]','attendance-week').click();
        expect(pinnedIds()).toEqual(['employees','payroll','attendance-day']);
        expect(root().querySelector('[role="status"]').textContent).toMatch(/Máximo 3/);
        expect(pin('[data-dnav-panel="asistencia"]','attendance-week').getAttribute('aria-pressed')).toBe('false');
        nav.destroy(); nav=createDesktopNav({getState:()=>state}); draw();
        expect(pinnedIds()).toEqual(['employees','payroll','attendance-day']);
        pin('[data-dnav-panel="asistencia"]','attendance-day').click();
        expect(pinnedIds()).toEqual(['employees','payroll']);
        expect(frequentIds()).toEqual([]);
        pin('.sidebar-pinned','employees').click();
        expect(pinnedIds()).toEqual(['payroll']);
        expect(frequentIds()).toEqual([]);
        pin('[data-dnav-panel="asistencia"]','attendance-week').click();
        expect(pinnedIds()).toEqual(['payroll','attendance-week']);
        pin('.sidebar-pinned','payroll').click();
        pin('.sidebar-pinned','attendance-week').click();
        expect(pinnedIds()).toEqual([]);
        expect(frequentIds()).toEqual(['attendance-day','employees','payroll']);
    });
    test('pin ranking uses real counts without duplicates, and ignores invalid stored values', () => {
        localStorage.setItem('sa.desktopNav.usage.v1',JSON.stringify({employees:10,payroll:5,loans:3,positions:2,reports:1}));
        localStorage.setItem('sa.desktopNav.pinned.v1',JSON.stringify(['employees','employees','tests','invalid','payroll']));
        nav.destroy(); nav=createDesktopNav({getState:()=>state}); draw();
        expect(pinnedIds()).toEqual(['employees','payroll']);
        expect(frequentIds()).toEqual([]);
        pin('.sidebar-pinned','employees').click();
        expect(frequentIds()).toEqual([]);
        pin('.sidebar-pinned','payroll').click();
        expect(frequentIds()).toEqual(['employees','payroll','loans']);
        pin('.sidebar-frequent','employees').click();
        pin('[data-dnav-panel="asistencia"]','attendance-week').click();
        setDeveloperMode(true); draw();
        expect(root().querySelector('[data-dnav-pin="tests"]')).toBeNull();
        root().querySelector('[data-dnav-toggle]').click();
        pin('.sidebar-pinned','employees').click();
        expect(pinnedIds()).toEqual(['employees','attendance-week']);
    });
});
