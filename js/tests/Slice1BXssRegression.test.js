/**
 * Suite TDD de regresión XSS para Slice 1B (#423).
 * Trazabilidad SDD: REQ-R1B-01 .. REQ-R1B-06.
 * @jest-environment jsdom
 */

import fs from 'fs';
import path from 'path';
import {
    state,
    calculateStats,
    getEmployeeMTDStats,
    getEmployeeTotalHours,
    getHoursWorked
} from '../modules/core/AppState.js';
import { DOMDiff } from '../modules/utils/DOMDiff.js';
import { Header } from '../modules/ui/Header.js';
import * as AttendanceUI from '../modules/ui/AttendanceUI.js';
import { ScrollService } from '../modules/services/ScrollService.js';
import * as EmployeesUI from '../modules/features/employees/EmployeesUI.js';
import * as AnalyticsUI from '../modules/features/analytics/AnalyticsUI.js';
import { EmployeeProfileModal } from '../modules/features/profile/EmployeeProfileModal.js';
import { ProfileTabNomina, ProfileTabResumen, ProfileTabAsistencia, ProfileTabDocumentos } from '../modules/features/profile/ProfileTabs.js';
import { generateLoansReadonlySection } from '../modules/features/profile/LoansReadonlySection.js';
import { ProfileHireDatePicker } from '../modules/features/profile/ProfilePickers.js';
import { EmployeeFloatingCard } from '../modules/ui/components/EmployeeFloatingCard.js';
import { EmployeeStatsService } from '../modules/features/stats/EmployeeStatsService.js';
import { payrollService } from '../modules/services/index.js';
import { parseDate } from '../modules/utils/DateUtils.js';

const XSS_NAME = '<img src=x onerror=alert(1)><b>Mal</b>';
const XSS_ATTR = 'x" onmouseover="alert(1)';
const XSS_SVG = '<svg onload=alert(1)>007';
const XSS_CSS = 'red; background:url(x)" onmouseover="alert(1)';

function assertNoInjectedXss(root, { allowImgSelector = null, allowOnAttrs = [] } = {}) {
    expect(root.querySelectorAll('script, svg[onload], iframe, object, embed').length).toBe(0);
    for (const img of root.querySelectorAll('img')) {
        if (!allowImgSelector || !img.matches(allowImgSelector)) {
            throw new Error(`Unexpected <img> injected: ${img.outerHTML}`);
        }
        const src = img.getAttribute('src');
        if (src !== null) {
            const cleanedSrc = src.replace(/[\u0000-\u001F\u007F]/g, '').trim();
            expect(cleanedSrc).not.toMatch(/^(?:javascript|vbscript|data):/i);
        }
    }
    for (const el of root.querySelectorAll('*')) {
        for (const attr of [...el.attributes]) {
            if (/^on/i.test(attr.name)) {
                expect(attr.value).not.toMatch(/alert\s*\(/i);
                const allowed = allowOnAttrs.some(
                    ([name, value]) => attr.name.toLowerCase() === name && attr.value === value
                );
                expect(allowed).toBe(true);
            }
            if (attr.name === 'style') {
                expect(attr.value).not.toMatch(/expression\s*\(|javascript:|url\s*\(\s*['"]?x/i);
            }
            if (['href', 'src', 'action', 'formaction'].includes(attr.name)) {
                const cleaned = attr.value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
                expect(cleaned).not.toMatch(/^(?:javascript|vbscript|data):/i);
                expect(cleaned).not.toMatch(/^(?:\/\/|\\|\/\\)/);
            }
        }
    }
}

describe('Slice 1B — Cierre XSS en Vistas Principales y Fallback (REQ-R1B-01 .. REQ-R1B-06)', () => {
    let snapshot;

    beforeEach(() => {
        document.body.innerHTML = '';
        localStorage.clear();
        snapshot = {
            selectedDate: state.selectedDate,
            employees: state.employees,
            positions: state.positions,
            leaders: state.leaders,
            attendance: state.attendance,
            attendanceByDate: state.attendanceByDate,
            settings: { ...state.settings },
            statsCache: { ...state.statsCache, mtd: { ...(state.statsCache?.mtd || {}) } },
            employeeFilter: state.employeeFilter,
            listDisplayMode: state.listDisplayMode,
            employeeViewMode: state.employeeViewMode,
            employeeFilters: state.employeeFilters,
            collapsedPositions: state.collapsedPositions,
            reportViewMode: state.reportViewMode,
            showEmployeeProfile: state.showEmployeeProfile,
            employeeProfile: { ...state.employeeProfile },
            showFloatingCard: state.showFloatingCard,
            floatingCardEmployee: state.floatingCardEmployee,
            floatingCardMonth: state.floatingCardMonth,
            cachedPayrollClosures: state.cachedPayrollClosures,
            showPastPeriodsModal: state.showPastPeriodsModal,
            employeeReportStartDate: state.employeeReportStartDate,
            employeeReportEndDate: state.employeeReportEndDate
        };
    });

    afterEach(() => {
        Object.assign(state, snapshot);
        document.body.innerHTML = '';
        delete window.currentUser;
        delete window.evilGlobal;
    });

    test('REQ-R1B-01: Header escapa companyName/activeProjectName, bloquea URLs inseguras y resiste Prototype keys', () => {
        const host = document.createElement('div');
        localStorage.setItem('asistencia_feature_projects', 'true');
        window.currentUser = {
            displayName: 'User" onmouseover="alert(1)',
            email: 'u@example.com',
            photoURL: null,
            providerData: [{ providerId: 'google.com', photoURL: ' \u0001jAvAsCrIpT:alert(1)' }]
        };
        DOMDiff.apply(host, Header({
            companyName: XSS_NAME,
            activeProjectName: XSS_NAME,
            activeTab: 'constructor'
        }));
        assertNoInjectedXss(host, { allowImgSelector: '.header-p2p-app-icon, .header-logo > img[src="./icon.svg"]' });
        expect(host.querySelector('.company-name')?.textContent).toBe(XSS_NAME);
        expect(host.querySelector('.header-project-name')?.textContent).toBe(XSS_NAME);
        expect(host.querySelector('.header-context-sub')).toBeNull();
        expect(host.querySelector('.header-user-avatar-img')).toBeNull();

        window.currentUser = {
            displayName: 'Ana Pérez',
            email: 'ana@example.com',
            photoURL: 'https://lh3.googleusercontent.com/photo.jpg'
        };
        DOMDiff.apply(host, Header({ companyName: 'Constructora', activeTab: 'attendance' }));
        assertNoInjectedXss(host, {
            allowImgSelector: '.header-p2p-app-icon, .header-user-avatar-img, .header-logo > img[src="./icon.svg"]',
            allowOnAttrs: [['onerror', 'this.remove()']]
        });
        expect(host.querySelector('.header-user-avatar-img')?.getAttribute('src'))
            .toBe('https://lh3.googleusercontent.com/photo.jpg');
    });

    test('REQ-R1B-02: AttendanceUI (WeekViewTotalsRow), ScrollService y AppState neutralizan XSS, NaN e Infinity', () => {
        const dKey = '2026-06-10';
        const pos = { id: XSS_ATTR, name: XSS_NAME, color: XSS_CSS, active: true, workingDays: [1, 2, 3, 4, 5] };
        const pos2 = { id: 'p2', name: '<b>Sec</b>', color: '#06b6d4', active: true, workingDays: [1, 2, 3, 4, 5] };
        const emp = { id: XSS_ATTR, name: XSS_NAME, number: XSS_SVG, positions: [pos.id, pos2.id], active: true, updatedAt: 1 };
        const empInf = { id: 'e-inf', name: 'Inf', number: 12, positions: [pos2.id], active: true };
        const att = {
            employeeId: emp.id,
            date: dKey,
            present: true,
            multiPosition: true,
            hoursWorked: '8<img src=x onerror=alert(1)>',
            overtimeHours: Number.NaN,
            positionHours: [{ positionId: pos.id, hours: '4<svg onload=alert(1)>', overtimeHours: 0 }]
        };
        const attInf = { employeeId: empInf.id, date: dKey, present: true, hoursWorked: 'Infinity' };
        state.selectedDate = parseDate(dKey);
        state.positions = [pos, pos2];
        state.employees = [emp, empInf];
        state.attendance = { [`${emp.id}-${dKey}`]: att, [`${empInf.id}-${dKey}`]: attInf };
        state.attendanceByDate = { [dKey]: [att, attInf] };
        state.settings = { ...state.settings, regularHoursPerDay: '8<img>', scrollbarMode: 'always" onmouseover="alert(1)' };
        state.employeeFilter = 'constructor';

        const dayStats = calculateStats();
        expect(Number.isFinite(dayStats.totalHours)).toBe(true);
        expect(dayStats.totalHours).toBe(0);
        expect(Number.isFinite(dayStats.overtimeHours)).toBe(true);

        const host = document.createElement('div');
        const posMap = new Map([[pos.id, pos], [pos2.id, pos2]]);
        const bundle = `
            ${AttendanceUI.StatsGrid()}
            ${AttendanceUI.EmployeeRow(emp)}
            ${AttendanceUI.EmployeeRowCompact(emp)}
            <table><tbody>
                ${AttendanceUI.WeekRow(emp, [parseDate(dKey)], posMap)}
                ${AttendanceUI.WeekViewTotalsRow([parseDate(dKey)])}
            </tbody></table>
            ${ScrollService.renderIndicators([emp])}
        `;
        DOMDiff.apply(host, bundle);

        assertNoInjectedXss(host);
        expect(host.querySelector('.stat-value-clock')?.textContent).toBe('0');
        expect(host.querySelector('#week-totals-row')?.textContent).toContain('0.0h');
        expect(host.querySelector('.filter-status-notification')).toBeNull();
        const miniMap = host.querySelector('#scroll-mini-map');
        expect(miniMap?.classList.contains('mode-on-scroll')).toBe(true);
        const posBtn = host.querySelector('.position-toggle');
        expect(posBtn?.getAttribute('style') || '').not.toContain('url(');
        expect(posBtn?.querySelector('.pos-dot')?.getAttribute('data-position-color')).toBe('#64748b');
        expect(host.querySelector('.hours-badge')?.textContent).not.toContain('<img');
        expect(host.querySelector('.week-position-toggle')?.textContent?.trim()).toBe(XSS_NAME.substring(0, 3));
        const dot = host.querySelector('.scroll-indicator');
        expect(dot?.getAttribute('title')).toContain(XSS_NAME);
    });

    test('REQ-R1B-03: EmployeesUI delega filtros positions/leaders sin on* inline ni prototipos ni bloque muerto', () => {
        const pos = { id: XSS_ATTR, name: XSS_NAME, color: XSS_CSS, active: true, hourlyRate: 150, leaderId: 'l1' };
        const leader = { id: 'l1', name: XSS_NAME, number: 1, active: true, color: '#06b6d4' };
        const emp = { id: XSS_ATTR, name: XSS_NAME, number: '101', positions: [pos.id], active: true, positionSalaries: {} };
        state.positions = [pos];
        state.leaders = [leader];
        state.employees = [emp];
        state.employeeViewMode = 'employees';
        state.employeeFilters = { search: XSS_ATTR, positionIds: [], leaderIds: [], status: 'active' };

        EmployeesUI.init({ state, saveToLocalStorage: jest.fn(), render: jest.fn(), services: {} });
        const host = document.createElement('div');
        document.body.appendChild(host);
        DOMDiff.apply(host, EmployeesUI.EmployeesTab());

        const staticSearchHandlers = [
            ['oninput', 'setEmployeeSearchFilter(this.value)'],
            ['oninput', 'filterEmployeeFilterOptions(this)']
        ];
        assertNoInjectedXss(host, { allowOnAttrs: staticSearchHandlers });
        const posFilter = host.querySelector('details.employee-multifilter[data-filter-kind="positions"]');
        const leaderFilter = host.querySelector('details.employee-multifilter[data-filter-kind="leaders"]');
        const posCb = posFilter?.querySelector('input[type="checkbox"][data-filter-toggle="positions"]');
        const leaderCb = leaderFilter?.querySelector('input[type="checkbox"][data-filter-toggle="leaders"]');
        expect(posFilter?.hasAttribute('ontoggle')).toBe(false);
        expect(posCb?.hasAttribute('onchange')).toBe(false);

        const openSpy = jest.fn();
        const togglePosSpy = jest.fn();
        const toggleLeaderSpy = jest.fn();
        window.setEmployeeFilterMenuOpen = openSpy;
        window.toggleEmployeePositionFilter = togglePosSpy;
        window.toggleEmployeeLeaderFilter = toggleLeaderSpy;
        try {
            posFilter.open = true;
            posFilter.dispatchEvent(new Event('toggle'));
            expect(openSpy).toHaveBeenCalledWith('positions', true);

            leaderFilter.open = true;
            leaderFilter.dispatchEvent(new Event('toggle'));
            expect(openSpy).toHaveBeenCalledWith('leaders', true);

            posCb.checked = true;
            posCb.dispatchEvent(new Event('change', { bubbles: true }));
            expect(togglePosSpy).toHaveBeenCalledWith(XSS_ATTR, true);

            leaderCb.checked = true;
            leaderCb.dispatchEvent(new Event('change', { bubbles: true }));
            expect(toggleLeaderSpy).toHaveBeenCalledWith('l1', true);

            const forgedDetails = document.createElement('details');
            forgedDetails.className = 'employee-multifilter';
            forgedDetails.dataset.filterKind = 'constructor';
            host.appendChild(forgedDetails);
            forgedDetails.dispatchEvent(new Event('toggle'));
            expect(openSpy).toHaveBeenCalledTimes(2);
        } finally {
            delete window.setEmployeeFilterMenuOpen;
            delete window.toggleEmployeePositionFilter;
            delete window.toggleEmployeeLeaderFilter;
        }

        state.employeeViewMode = 'modo-invalido';
        DOMDiff.apply(host, EmployeesUI.EmployeesTab());
        assertNoInjectedXss(host, { allowOnAttrs: staticSearchHandlers });
        expect(host.querySelector('.filter-pill')).toBeNull();
    });

    test('REQ-R1B-04: AnalyticsUI escapa reportes/cierres, sort numérico y allowlist estricto para date-picker', () => {
        const dKey = '2026-06-10';
        const pos = { id: XSS_ATTR, name: XSS_NAME, color: XSS_CSS, active: true, workingDays: [1, 2, 3, 4, 5] };
        const emp = { id: XSS_ATTR, name: XSS_NAME, number: 101, positions: [pos.id], active: true };
        const emp2 = { id: 'e2', name: XSS_NAME, number: XSS_SVG, positions: [pos.id], active: true };
        const att = { employeeId: emp.id, date: dKey, present: true, hoursWorked: '8<img src=x onerror=alert(1)>' };
        state.positions = [pos];
        state.employees = [emp, emp2];
        state.attendance = { [`${emp.id}-${dKey}`]: att };
        state.reportViewMode = 'employee-report';
        state.employeeReportStartDate = parseDate(dKey);
        state.employeeReportEndDate = parseDate(dKey);
        state.collapsedPositions = { general: false, [pos.id]: false };
        state.showPastPeriodsModal = true;
        state.cachedPayrollClosures = [{
            id: 'c1',
            periodStart: XSS_ATTR,
            periodEnd: dKey,
            closedAt: XSS_ATTR,
            employeeCount: '3<img src=x onerror=alert(1)>'
        }];

        AnalyticsUI.init({ state, render: jest.fn(), saveToLocalStorage: jest.fn() });
        const host = document.createElement('div');
        document.body.appendChild(host);
        DOMDiff.apply(host, AnalyticsUI.ReportsTab());

        assertNoInjectedXss(host);
        expect(host.querySelector('.report-position-dot')?.getAttribute('style') || '').toContain('#64748b');

        const evilSpy = jest.fn();
        const selectSpy = jest.fn();
        const prevMonthSpy = jest.fn();
        window.evilGlobal = evilSpy;
        const prevAnalytics = window.AnalyticsUI;
        window.AnalyticsUI = {
            selectStartDate: selectSpy,
            changeStartDatePickerMonth: prevMonthSpy
        };
        try {
            const forgedBtn = document.createElement('button');
            forgedBtn.setAttribute('data-analytics-action', 'date-picker-select');
            forgedBtn.setAttribute('data-fn', 'evilGlobal');
            forgedBtn.setAttribute('data-date', dKey);
            host.appendChild(forgedBtn);
            forgedBtn.click();
            expect(evilSpy).not.toHaveBeenCalled();

            const validBtn = document.createElement('button');
            validBtn.setAttribute('data-analytics-action', 'date-picker-select');
            validBtn.setAttribute('data-fn', 'AnalyticsUI.selectStartDate');
            validBtn.setAttribute('data-date', dKey);
            host.appendChild(validBtn);
            validBtn.click();
            expect(selectSpy).toHaveBeenCalledWith(dKey);

            const prevBtn = document.createElement('button');
            prevBtn.setAttribute('data-analytics-action', 'date-picker-prev');
            prevBtn.setAttribute('data-fn', 'AnalyticsUI.changeStartDatePickerMonth');
            host.appendChild(prevBtn);
            prevBtn.click();
            expect(prevMonthSpy).toHaveBeenCalledWith(-1);
        } finally {
            window.AnalyticsUI = prevAnalytics;
        }
    });

    test('REQ-R1B-05: Perfil (factores vacíos/nulos), AppState MTD/Hours, FloatingCard multi-pos y CalendarView bloquean XSS/NaN', () => {
        const dKey = '2026-06-10';
        const pos = { id: XSS_ATTR, name: XSS_NAME, color: XSS_CSS, hourlyRate: 100, workingDays: [1, 2, 3, 4, 5], active: true };
        const pos2 = { id: 'p2', name: '<b>Puesto 2</b>', color: '#06b6d4', hourlyRate: 120, workingDays: [1, 2, 3, 4, 5], active: true };
        const emp = {
            id: XSS_ATTR,
            name: XSS_NAME,
            number: XSS_SVG,
            phone: XSS_NAME,
            email: XSS_NAME,
            notes: `nota ' " ${XSS_NAME}`,
            hireDate: 'invalid-date',
            positions: [pos.id, pos2.id],
            active: true,
            loans: [{ id: 'ln1', concept: XSS_NAME, startDate: XSS_NAME, status: 'constructor', principal: 1000, payments: [] }],
            paymentHistory: [{ date: '2026-06-01', amount: 500, period: XSS_NAME }]
        };
        state.positions = [pos, pos2];
        state.employees = [emp];
        state.selectedDate = parseDate(dKey);
        state.attendance = {
            [`${emp.id}-${dKey}`]: {
                present: true,
                hoursWorked: '8<img src=x onerror=alert(1)>',
                overtimeHours: '1<svg onload=alert(1)>',
                positionHours: [{ positionId: pos.id, hours: '4', overtimeHours: 'NaN<img>' }]
            }
        };
        state.settings = {
            ...state.settings,
            regularHoursPerDay: '8<svg onload=alert(1)>',
            overtimeFactor: '',
            holidayFactor: null
        };
        state.showEmployeeProfile = true;
        state.showFloatingCard = true;
        state.floatingCardEmployee = emp;
        state.floatingCardMonth = parseDate(dKey);
        state.showProfileHireDatePicker = true;
        state.employeeProfile = {
            ...state.employeeProfile,
            employeeId: emp.id,
            activeTab: 'resumen',
            periodStart: '2026-06-01',
            periodEnd: dKey,
            deductions: []
        };

        // AppState.getHoursWorked / getEmployeeTotalHours / getEmployeeMTDStats (S1B-02/R1B-S3)
        expect(getHoursWorked(emp.id, dKey)).toBe(0);
        expect(getEmployeeTotalHours(emp.id, dKey, dKey)).toBe(0);
        const mtd = getEmployeeMTDStats(emp.id);
        expect(Number.isFinite(mtd.hours)).toBe(true);
        expect(mtd.hours).toBe(0);
        expect(Number.isFinite(mtd.overtime)).toBe(true);
        expect(mtd.overtime).toBe(0);

        const calcSpy = jest.spyOn(payrollService, 'calculateEmployeePayroll').mockReturnValue({
            bruto: 800,
            neto: 800,
            totalDeductions: 0,
            totalBonuses: 0,
            totalAdvances: 0,
            breakdown: [{
                positionId: pos.id,
                positionName: pos.name,
                positionColor: pos.color,
                days: 1,
                hourlyRate: 100,
                monthlyEquivalent: 16000,
                regularHours: 8,
                regularAmount: 800,
                overtimeHours: 1,
                overtimeRate: 150,
                overtimeAmount: 150,
                restDayHours: 1,
                restDayFactor: null,
                restDayRate: 150,
                restDayAmount: 150,
                holidayHours: 1,
                holidayRate: 200,
                holidayAmount: 200,
                subtotal: 800
            }]
        });

        const statsSvc = new EmployeeStatsService(state, payrollService, null);
        try {
            const totalHours = statsSvc.getEmployeeTotalHours(emp.id, dKey, dKey);
            expect(typeof totalHours).toBe('number');
            expect(totalHours).toBe(0);

            const fc = new EmployeeFloatingCard(statsSvc);
            const nominaHtml = ProfileTabNomina(emp);
            expect(nominaHtml).toContain('(1x)');
            expect(nominaHtml).toContain('(1.5x)');
            expect(nominaHtml).toContain('(2x)');
            expect(nominaHtml).not.toContain('(0x)');
            expect(nominaHtml).not.toContain('$NaN/día');

            const host = document.createElement('div');
            document.body.appendChild(host);
            DOMDiff.apply(host, `
                ${EmployeeProfileModal()}
                ${nominaHtml}
                ${ProfileTabResumen(emp)}
                ${ProfileTabAsistencia(emp)}
                ${ProfileTabDocumentos(emp)}
                ${generateLoansReadonlySection(emp)}
                ${ProfileHireDatePicker(emp)}
                ${fc.render()}
            `);

            assertNoInjectedXss(host, {
                allowImgSelector: '.employee-avatar__image',
                allowOnAttrs: [
                    ['onmouseover', "this.style.background='#1a2332'"],
                    ['onmouseout', "this.style.background='#0f172a'"],
                    ['onmouseover', "this.style.background='rgba(6,182,212,0.15)'; this.style.borderColor='rgba(6,182,212,0.3)';"],
                    ['onmouseout', "this.style.background='rgba(6,182,212,0.1)'; this.style.borderColor='rgba(6,182,212,0.2)';"]
                ]
            });
            expect(host.querySelector('.floating-card-title')?.textContent).toBe(XSS_NAME);
            expect(host.querySelector('.floating-card .stat-mini-value')?.textContent).toBe('0h');
            expect(host.querySelector('.floating-card [data-fc-action="toggle-position"]')?.textContent?.trim()).toBe(XSS_NAME);
            expect(host.querySelector('.calendar-day[title*="NaNh"]')).toBeNull();

            const evilSpy = jest.fn();
            const monthSpy = jest.fn();
            window.evilGlobal = evilSpy;
            window.changeFloatingMonth = monthSpy;
            const forgedNav = document.createElement('button');
            forgedNav.setAttribute('data-cv-nav-action', 'evilGlobal');
            forgedNav.setAttribute('data-cv-delta', '1');
            host.appendChild(forgedNav);
            forgedNav.click();
            expect(evilSpy).not.toHaveBeenCalled();

            const validNav = host.querySelector('[data-cv-nav-action="changeFloatingMonth"][data-cv-delta="1"]');
            validNav?.click();
            expect(monthSpy).toHaveBeenCalledWith(1);
        } finally {
            calcSpy.mockRestore();
            delete window.changeFloatingMonth;
        }
    });

    test('REQ-R1B-06: index.html fallback window.onerror construye DOM puro sin innerHTML ni onclick ni duplicados', () => {
        const html = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
        const scripts = new DOMParser().parseFromString(html, 'text/html').scripts;
        expect(Array.from(scripts).every(script => script.src && !script.textContent.trim())).toBe(true);
        expect(html.match(/<script\b[^>]*>/i)?.[0]).toBe('<script src="js/boot-error-guard.js">');
        const script = fs.readFileSync(path.resolve(__dirname, '../boot-error-guard.js'), 'utf8');
        const executableScript = script.replace(/\/\/.*$/gm, '');
        expect(executableScript).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write|\bimport\s/);

        const prevNotification = window.Notification;
        const prevOnerror = window.onerror;
        const prevUnhandled = window.onunhandledrejection;
        try {
            window.Notification = undefined;
            const evalFn = new Function(script);
            evalFn();

            window.onerror('<img src=x onerror=alert(1)>', 'app.js', 12, 4, new Error('fail'));
            window.onerror('second boom', 'app.js', 14, 2, new Error('fail2'));
            const banners = document.querySelectorAll('#critical-system-error');
            expect(banners.length).toBe(1);
            const banner = banners[0];
            expect(banner.getAttribute('role')).toBe('alert');
            expect(banner.textContent).toContain('second boom');
            expect(banner.querySelectorAll('img, [onclick]').length).toBe(0);
            expect(banner.querySelector('button')?.getAttribute('type')).toBe('button');
        } finally {
            window.Notification = prevNotification;
            window.onerror = prevOnerror;
            window.onunhandledrejection = prevUnhandled;
        }
    });
});
