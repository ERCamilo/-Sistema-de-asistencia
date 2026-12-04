/** @jest-environment jsdom */
import { createDesktopNav } from '../modules/ui/navigation/DesktopNav.js';
import { navSections, navIcon, _resetBottomNavState } from '../modules/ui/navigation/BottomNav.js';
import { setDeveloperMode } from '../modules/ui/settings/DeveloperMode.js';

describe('Desktop navigation shares mobile routes and glyphs', () => {
    let nav, state, changeTab, changeViewMode, openEmpleadosPersonal;
    const root = () => document.querySelector('.app-sidebar');
    const section = id => root().querySelector('[data-dnav-section="'+id+'"]');
    const item = id => root().querySelector('[data-dnav-item="'+id+'"]');
    const draw = () => { document.body.innerHTML = nav.render(state, {activeEmployees: 14, activeLoans: 3, version: '1.7.167'}); };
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
        expect(root().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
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
        expect(root().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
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
});
