const fs = require('fs');
const path = require('path');

const read = relative => fs.readFileSync(path.resolve(__dirname, relative), 'utf8');
const FIREBASE = read('../modules/services/FirebaseService.js');
const PERSISTENCE = read('../modules/services/PersistenceService.js');
const APP = read('../app.js');
const ANALYTICS = read('../modules/features/analytics/AnalyticsUI.js');

describe('attendance range loading wiring', () => {
    test('Firebase exposes bounded document-id reads without passive lastAccessed writes', () => {
        const rangeMethod = FIREBASE.slice(
            FIREBASE.indexOf('async getAttendanceRange('),
            FIREBASE.indexOf('async getAllAttendance(')
        );
        const subscription = FIREBASE.slice(
            FIREBASE.indexOf('subscribeToAttendanceZonal('),
            FIREBASE.indexOf('async getFullState(')
        );

        expect(rangeMethod).toContain("where(documentId(), '>=', startDate)");
        expect(rangeMethod).toContain("where(documentId(), '<=', endDate)");
        expect(rangeMethod).not.toMatch(/lastAccessed\s*=\s*Date\.now/);
        expect(subscription).not.toMatch(/lastAccessed\s*=\s*Date\.now/);
    });

    test('PersistenceService merges explicit ranges and re-caches them in attendance IndexedDB', () => {
        expect(PERSISTENCE).toContain('createAttendanceRangeLoader({');
        expect(PERSISTENCE).toContain('FirebaseService.getAttendanceRange(startDate, endDate)');
        expect(PERSISTENCE).toContain("indexedDBService.batchUpdate('attendance', records)");
        expect(PERSISTENCE).toMatch(/export function ensureAttendanceRange\(startDate, endDate, options\)/);
    });

    test('every dashboard export awaits its complete attendance range', () => {
        for (const name of ['exportExcel', 'exportPDF', 'exportCSV']) {
            const block = APP.match(new RegExp(`window\\.${name}\\s*=\\s*async function[\\s\\S]*?\\n};`))?.[0] || '';
            expect(block).toContain('await ensureAttendanceRange(');
            expect(block.indexOf('await ensureAttendanceRange(')).toBeLessThan(block.indexOf('calculateReportData('));
        }
    });

    test('attendance navigation awaits an uncached selected range before rendering', () => {
        expect(APP).toMatch(/async function _ensureSelectedAttendanceRange\(range\)/);
        expect(APP).toContain('attendanceSubscription.covers(range)');
        expect(APP).toContain('{ requireComplete: true }');
        const block = APP.slice(APP.indexOf('async function navigateAttendanceDate('), APP.indexOf('window.changePeriodPage', APP.indexOf('async function navigateAttendanceDate(')));
        expect(block).toContain('await _ensureSelectedAttendanceRange(range)');
        expect(block.indexOf('await _ensureSelectedAttendanceRange(range)')).toBeLessThan(block.indexOf('applyAttendanceDate(nextDate, options)'));
        expect(block).not.toContain('showLoader');
        expect(block).toContain('setAttendanceDateBusy(Boolean(attendanceDateRecovery), false)');
        for (const name of ['changeDate', 'changeViewMode', 'changeAttendanceWeekSpan', 'goToToday', 'selectDate', 'selectAttendanceDate', 'changePeriodPage', 'selectAttendanceDetailDate']) {
            const start = APP.lastIndexOf('window.' + name + ' =');
            expect(APP.slice(start, start + 400)).toContain('navigateAttendanceDate');
        }
    });

    test('employee Excel report loads its range before calculating rows', () => {
        const block = ANALYTICS.match(/export async function exportEmployeeReportExcel\([\s\S]*?\n}/)?.[0] || '';
        expect(block).toContain('await context.services.ensureAttendanceRange(');
        expect(block.indexOf('ensureAttendanceRange(')).toBeLessThan(block.indexOf('calculateEmployeeReportData('));
        expect(block).toContain('No se pudo cargar el período completo');
    });
});
