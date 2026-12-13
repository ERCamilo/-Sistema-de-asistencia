/**
 * Suite TDD de regresión XSS para Slice 1C (#423).
 * Trazabilidad SDD: REQ-R1C-01 .. REQ-R1C-05.
 * @jest-environment jsdom
 */

import { jest } from '@jest/globals';
import { Modal } from '../modules/components/Modal.js';
import { EmployeeModal } from '../modules/ui/modals/EmployeeModal.js';
import { LeaderModal } from '../modules/ui/modals/LeaderModal.js';
import { PositionModal } from '../modules/ui/modals/PositionModal.js';
import { AdvancedAttendanceModal } from '../modules/ui/modals/AdvancedAttendanceModal.js';
import { SnapshotDiffModal } from '../modules/ui/SnapshotDiffModal.js';
import { IncomingChangeModal } from '../modules/ui/IncomingChangeModal.js';
import { OutgoingConflictModal } from '../modules/ui/OutgoingConflictModal.js';
import { confirmDataOperation } from '../modules/ui/DataOpsModals.js';
import { WeatherPanel } from '../modules/features/weather/WeatherPanel.js';
import { notifyPayRateChange } from '../modules/features/payroll/PayRateChangeNotice.js';
import { toggleLeaderStatus } from '../modules/features/employees/LeadersList.js';
import { toggleEmployeeStatus } from '../modules/features/employees/EmployeesList.js';
import { togglePositionStatus } from '../modules/features/employees/PositionsList.js';
import { state } from '../modules/core/AppState.js';
import { html } from '../modules/utils/SafeHtml.js';

const XSS_PAYLOAD = '<img src=x onerror=alert(1)><b>Mal</b>';
const XSS_ATTR = 'x" onmouseover="alert(1)';
const XSS_SINGLE = "x' onfocus='alert(1)";
const XSS_NOSCRIPT = '<noscript><img src=x onerror=alert(1)></noscript>';
const XSS_SVG = '<svg onload=alert(1)>Bad';

function assertNoInjectedXss(root, { allowImgSelector = null } = {}) {
    expect(root.querySelectorAll('script, svg[onload], iframe, object, embed').length).toBe(0);
    for (const img of root.querySelectorAll('img')) {
        if (!allowImgSelector || !img.matches(allowImgSelector)) {
            throw new Error(`Unexpected <img> injected: ${img.outerHTML}`);
        }
    }
    for (const el of root.querySelectorAll('*')) {
        for (const attr of [...el.attributes]) {
            if (/^on/i.test(attr.name)) {
                throw new Error(`Unexpected inline handler attribute: ${attr.name}="${attr.value}" on <${el.tagName.toLowerCase()}>`);
            }
            if (attr.name === 'style') {
                expect(attr.value).not.toMatch(/expression\s*\(|javascript\s*:|@import|url\s*\(/i);
            }
            if (['href', 'src', 'action', 'formaction'].includes(attr.name)) {
                const cleaned = attr.value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
                expect(cleaned).not.toMatch(/^(?:javascript|vbscript|data):/i);
            }
        }
    }
}

function cleanupAllModals() {
    document.querySelectorAll(
        '.modal-overlay, .snapshot-diff-modal, .incoming-change-modal, .outgoing-conflict-modal'
    ).forEach(el => el.remove());
    document.body.style.overflow = '';
}

describe('Slice 1C — Cierre XSS en Modal, Modales Operativos/Conflicto y Clima (REQ-R1C-01 .. REQ-R1C-05)', () => {
    let snapshot;

    beforeEach(() => {
        jest.useFakeTimers();
        cleanupAllModals();
        document.body.innerHTML = '';
        localStorage.clear();
        snapshot = {
            selectedDate: state.selectedDate,
            selectedEmployee: state.selectedEmployee,
            employees: state.employees,
            positions: state.positions,
            leaders: state.leaders,
            attendance: state.attendance,
            settings: { ...state.settings },
            weather: state.weather,
            showOptionalFields: state.showOptionalFields
        };
        state.selectedDate = '2026-12-01';
        state.employees = [];
        state.positions = [];
        state.leaders = [];
        state.attendance = {};
        state.settings = {
            ...state.settings,
            regularHoursPerDay: 8,
            overtimeFactor: 1.5,
            holidayFactor: 2,
            restDayFactor: 1.5,
            weatherEnabled: true
        };
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        cleanupAllModals();
        document.body.innerHTML = '';
        Object.assign(state, snapshot);
        delete window.updateAdvancedTotalHours;
    });

    test('REQ-R1C-05: Modal escapa título/subtítulo/botones/confirm/alert/prompt, neutraliza <noscript> y bloquea clases/estilos/prototipos inseguros', async () => {
        const modal = new Modal({
            title: `${XSS_PAYLOAD} ${XSS_NOSCRIPT}`,
            subtitle: `Sub ${XSS_NOSCRIPT}`,
            size: 'toString',
            variant: 'drawer',
            position: 'constructor',
            content: '<p>Cuerpo</p>',
            buttons: [
                {
                    text: `Btn ${XSS_NOSCRIPT}`,
                    class: 'btn-primary" onclick="alert(1)',
                    style: 'background: url(javascript:alert(1)); width: expression(alert(1))'
                }
            ]
        });
        const el = modal.render();
        assertNoInjectedXss(el);

        const container = el.querySelector('[data-modal-container]');
        expect(container.classList.contains('modal-medium')).toBe(true);
        expect(container.classList.contains('modal-drawer-center')).toBe(true);
        expect(el.outerHTML).not.toContain('function toString');
        expect(el.outerHTML).not.toContain('function Object');
        expect(el.querySelector('.modal-title').textContent).toContain('<img src=x onerror=alert(1)>');
        expect(el.querySelector('.modal-subtitle').textContent).toContain('<noscript>');
        expect(el.querySelector('.modal-close').getAttribute('type')).toBe('button');

        const footerBtn = el.querySelector('.modal-btn');
        expect(footerBtn.getAttribute('type')).toBe('button');
        expect(footerBtn.textContent).toContain('<noscript>');
        expect(footerBtn.hasAttribute('onclick')).toBe(false);
        expect(footerBtn.getAttribute('style') || '').toBe('');

        // SafeHtml explícito no debe sufrir doble escape
        const safeModal = new Modal({
            title: html`<span>Título</span>`,
            subtitle: html`<em>Sub</em>`,
            buttons: [{ text: html`<b>Aceptar</b>` }]
        }).render();
        expect(safeModal.querySelector('.modal-title span')?.textContent).toBe('Título');
        expect(safeModal.querySelector('.modal-subtitle em')?.textContent).toBe('Sub');
        expect(safeModal.querySelector('.modal-btn b')?.textContent).toBe('Aceptar');

        // Modal.confirm / Modal.alert escapan strings planos y aceptan SafeHtml
        const confirmP = Modal.confirm({ title: 'T', message: XSS_PAYLOAD });
        let overlay = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(overlay);
        expect(overlay.querySelector('.modal-body').textContent).toContain('<img src=x');
        overlay.querySelector('[data-modal-close]').click();
        await confirmP;
        cleanupAllModals();

        const alertP = Modal.alert({ title: 'A', message: html`<strong>Hola</strong>` });
        overlay = document.body.querySelector('.modal-overlay');
        expect(overlay.querySelector('.modal-body strong')?.textContent).toBe('Hola');
        overlay.querySelector('[data-modal-close]').click();
        await alertP;
        cleanupAllModals();

        // Modal.prompt: ID único en llamadas seguidas, allowlist inputType y escape de comilla simple
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1700000000000);
        try {
            const p1 = Modal.prompt({
                title: `P1 ${XSS_SINGLE}`,
                message: XSS_PAYLOAD,
                inputType: 'text" onmouseover="alert(1)',
                placeholder: XSS_SINGLE,
                defaultValue: XSS_ATTR
            });
            const p2 = Modal.prompt({ title: 'P2', message: 'Segundo' });
            const inputs = [...document.querySelectorAll('.modal-overlay input')];
            expect(inputs).toHaveLength(2);
            expect(inputs[0].id).not.toBe(inputs[1].id);
            expect(inputs[0].getAttribute('type')).toBe('text');
            expect(inputs[0].getAttribute('placeholder')).toBe(XSS_SINGLE);
            expect(inputs[0].value).toBe(XSS_ATTR);
            document.querySelectorAll('.modal-overlay').forEach(ov => {
                assertNoInjectedXss(ov);
                ov.querySelector('[data-modal-close]').click();
            });
            await Promise.all([p1, p2]);
        } finally {
            nowSpy.mockRestore();
        }
    });

    test('REQ-R1C-01: EmployeeModal, LeaderModal, PositionModal y AdvancedAttendanceModal escapan datos y eliminan inline onchange', () => {
        const leader = {
            id: `ldr-${XSS_ATTR}`,
            number: `01${XSS_SVG}`,
            name: `Líder ${XSS_PAYLOAD} O'Connor & Co`,
            phone: XSS_ATTR,
            email: XSS_ATTR,
            notes: `</textarea>${XSS_PAYLOAD}`,
            restDayFactor: 'NaN',
            active: true
        };
        const pos = {
            id: 'pos-1',
            name: `Albañil ${XSS_PAYLOAD}`,
            color: 'red; background:url(javascript:alert(1))',
            leaderId: leader.id,
            hourlyRate: 150,
            workingDays: [1, 2, 3, 4, 5],
            restDayFactor: 'Infinity',
            active: true
        };
        const emp = {
            id: `emp-${XSS_SINGLE}`,
            key: `emp-${XSS_SINGLE}`,
            number: `009`,
            name: `Juan ${XSS_PAYLOAD} & "Cía"`,
            phone: XSS_ATTR,
            email: XSS_ATTR,
            notes: `</textarea>${XSS_PAYLOAD}`,
            positions: [pos.id],
            active: true
        };
        state.leaders = [leader];
        state.positions = [pos];
        state.employees = [emp];
        state.attendance[`${emp.id}-2026-12-01`] = {
            employeeId: emp.id,
            date: '2026-12-01',
            present: true,
            hoursWorked: 8,
            overtimeHours: 0,
            notes: `</textarea>${XSS_PAYLOAD}`,
            positionHours: [{ positionId: pos.id, hours: '8<img src=x>', overtimeHours: 'bad' }]
        };

        // 1. EmployeeModal (sin doble escape en subtítulo)
        EmployeeModal.open(emp.id);
        let ov = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(ov, { allowImgSelector: 'img.employee-avatar__image:not([src])' });
        expect(ov.querySelector('.modal-subtitle').textContent).toBe(emp.name);
        expect(ov.querySelector('#empNotes').value).toBe(emp.notes);
        cleanupAllModals();

        // Modal de impacto al remover posición
        EmployeeModal._showPositionRemovalImpact({
            emp: { ...emp, name: `Emp ${XSS_PAYLOAD}` },
            items: [{
                pid: pos.id,
                audit: { count: '2', firstDate: XSS_PAYLOAD, lastDate: XSS_SVG, totalHours: '16' }
            }],
            remaining: ['pos-2'],
            state: {
                positions: [
                    pos,
                    { id: 'pos-2', name: `Dest ${XSS_PAYLOAD}`, hourlyRate: 200 }
                ]
            },
            onDecide: () => {}
        });
        ov = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(ov);
        expect(ov.querySelector('.modal-title').textContent).toContain('<img src=x');
        cleanupAllModals();

        // 2. LeaderModal
        LeaderModal.open(leader.id);
        ov = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(ov);
        expect(ov.querySelector('.modal-subtitle').textContent).toBe(leader.name);
        expect(ov.querySelector('#ldrName').value).toBe(leader.name);
        expect(ov.querySelector('#ldrRestDayFactor').getAttribute('placeholder')).toContain('1.5x');
        cleanupAllModals();

        // 3. PositionModal
        const posModal = PositionModal.open(pos.id);
        ov = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(ov);
        expect(ov.querySelector('.modal-subtitle').textContent).toBe(pos.name);
        expect(ov.querySelector('#posName').value).toBe(pos.name);
        expect(ov.querySelector('#hourlyRatePreview').textContent).not.toContain('NaN');
        expect(ov.querySelector('#hourlyRatePreview').textContent).not.toContain('Infinity');
        expect(posModal).toBeTruthy();
        cleanupAllModals();

        // 4. AdvancedAttendanceModal (sin inline onchange y delegación activa)
        AdvancedAttendanceModal.open(emp.id);
        ov = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(ov);
        expect(ov.querySelectorAll('[onchange]').length).toBe(0);
        const hourInput = ov.querySelector('.pos-hour-input');
        expect(hourInput.value).toBe('0');
        hourInput.value = '6.5';
        hourInput.dispatchEvent(new Event('change', { bubbles: true }));
        expect(ov.querySelector('#totalHoursDisplay').textContent.trim()).toBe('6.5h');
        cleanupAllModals();
    });

    test('REQ-R1C-02: SnapshotDiffModal, IncomingChangeModal, OutgoingConflictModal y DataOpsModals escapan payloads y resisten prototipos', async () => {
        // 1. SnapshotDiffModal + limpieza de listener keydown en Cancelar
        let cancelCount = 0;
        const snapState = { employees: [], loans: [], positions: [], attendance: {} };
        const currState = {
            employees: [{ id: '1', name: XSS_PAYLOAD }],
            loans: [{ id: 'l1', name: XSS_PAYLOAD, amount: `100${XSS_SVG}` }],
            positions: [{ id: 'p1', name: XSS_PAYLOAD }],
            attendance: {}
        };
        const snapModal = SnapshotDiffModal.show(snapState, currState, {
            snapshotMeta: { reason: 'unknown', reasonLabel: XSS_PAYLOAD },
            onCancel: () => { cancelCount++; }
        });
        assertNoInjectedXss(snapModal);
        expect(snapModal.textContent).toContain('<img src=x onerror=alert(1)>');
        snapModal.querySelector('[data-action="cancel"]').click();
        expect(cancelCount).toBe(1);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(cancelCount).toBe(1);
        cleanupAllModals();

        // 2. IncomingChangeModal con claves de Object.prototype
        const incModal = IncomingChangeModal.show([
            {
                kind: 'toString',
                entityType: 'constructor',
                severity: 'significant',
                entityId: `${XSS_PAYLOAD}123456`,
                description: XSS_PAYLOAD
            }
        ]);
        assertNoInjectedXss(incModal);
        expect(incModal.textContent).not.toContain('function toString');
        expect(incModal.textContent).not.toContain('function Object');
        incModal.querySelector('[data-action="reject"]').click();
        cleanupAllModals();

        // 3. OutgoingConflictModal con comillas y forged data-conflict-choice="toString"
        const outModal = OutgoingConflictModal.show({
            preview: true,
            detail: `${XSS_PAYLOAD} ${XSS_SINGLE}`
        });
        assertNoInjectedXss(outModal);
        expect(outModal.textContent).toContain(XSS_SINGLE);
        const fakeChoiceBtn = document.createElement('button');
        fakeChoiceBtn.dataset.conflictChoice = 'toString';
        outModal.appendChild(fakeChoiceBtn);
        fakeChoiceBtn.click();
        expect(outModal.querySelector('#outgoing-conflict-title')).not.toBeNull();
        cleanupAllModals();

        // 4. DataOpsModals con comilla simple en ID y flow='toString'
        const opsPromise = confirmDataOperation({
            title: XSS_PAYLOAD,
            flow: 'toString',
            bullets: [XSS_PAYLOAD],
            checkboxes: [{ id: XSS_SINGLE, label: XSS_PAYLOAD }],
            requireTyping: XSS_ATTR,
            confirmText: XSS_PAYLOAD,
            cancelText: XSS_SVG
        });
        const opsOverlay = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(opsOverlay);
        expect(opsOverlay.querySelector('.dataops-flow')).toBeNull();
        const chk = opsOverlay.querySelector('input[type="checkbox"]');
        expect(chk.getAttribute('data-check-id')).toBe(XSS_SINGLE);
        opsOverlay.querySelector('[data-modal-close]').click();
        await opsPromise;
    });

    test('REQ-R1C-03: WeatherPanel escapa ubicación/proveedor/métricas externas y usa data-app-stop-only en lugar de onclick', () => {
        state.weather = {
            panelOpen: true,
            cache: {
                provider: XSS_PAYLOAD,
                location: { name: XSS_PAYLOAD },
                current: {
                    fetchedAt: 1700000000000,
                    data: {
                        temp: 28,
                        icon: 'rain',
                        precipChance: XSS_SVG,
                        precipMm: 10,
                        windKph: XSS_PAYLOAD,
                        humidity: '60<img src=x onerror=alert(1)>',
                        uv: 5
                    }
                },
                hourly: {
                    fetchedAt: 1700000000000,
                    data: [{ hourLabel: XSS_PAYLOAD, icon: 'sun', temp: 29, precipChance: XSS_ATTR }]
                },
                forecast: { fetchedAt: 1700000000000, data: [] }
            }
        };
        const host = document.createElement('div');
        host.innerHTML = WeatherPanel();
        assertNoInjectedXss(host);
        const panel = host.querySelector('.weather-panel');
        expect(panel).not.toBeNull();
        expect(panel.getAttribute('onclick')).toBeNull();
        expect(panel.dataset.appStopOnly).toBe('1');
        expect(panel.textContent).toContain('<img src=x onerror=alert(1)>');
    });

    test('REQ-R1C-04: Callers con formato HTML intencional conservan formato/SVG sin doble escape ni XSS', async () => {
        // 1. PayRateChangeNotice conserva <strong> y escapa subject hostil
        state.settings.payPeriod = { periodStart: '2026-12-01', periodLength: 15 };
        const noticePromise = notifyPayRateChange(state, { subject: `Puesto ${XSS_PAYLOAD} & Co` });
        let overlay = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(overlay);
        expect(overlay.querySelector('.modal-body strong')).not.toBeNull();
        expect(overlay.querySelector('.modal-body').textContent).toContain('Puesto <img src=x onerror=alert(1)><b>Mal</b> & Co');
        overlay.querySelector('.modal-btn').click();
        await noticePromise;
        cleanupAllModals();

        // 2. LeadersList / EmployeesList / PositionsList conservan <svg> en title y escapan nombres una sola vez
        const { default: icons } = await import('../modules/ui/IconSystem.js');
        const iconSpy = jest.spyOn(icons, 'get').mockReturnValue('<svg data-icon="ok"></svg>');
        try {
            state.leaders = [{ id: 'l1', name: `Líder ${XSS_PAYLOAD} & Cía`, active: true }];
            state.employees = [{ id: 'e1', key: 'e1', name: `Emp ${XSS_PAYLOAD} & Cía`, active: true }];
            state.positions = [{ id: 'p1', name: `Pos ${XSS_PAYLOAD} & Cía`, active: true }];

            toggleLeaderStatus('l1');
            overlay = document.body.querySelector('.modal-overlay');
            assertNoInjectedXss(overlay);
            expect(overlay.querySelector('.modal-title svg[data-icon="ok"]')).not.toBeNull();
            expect(overlay.querySelector('.modal-body').textContent).toContain(state.leaders[0].name);
            cleanupAllModals();

            toggleEmployeeStatus('e1');
            overlay = document.body.querySelector('.modal-overlay');
            assertNoInjectedXss(overlay);
            expect(overlay.querySelector('.modal-title svg[data-icon="ok"]')).not.toBeNull();
            expect(overlay.querySelector('.modal-body').textContent).toContain(state.employees[0].name);
            cleanupAllModals();

            togglePositionStatus('p1');
            overlay = document.body.querySelector('.modal-overlay');
            assertNoInjectedXss(overlay);
            expect(overlay.querySelector('.modal-title svg[data-icon="ok"]')).not.toBeNull();
            expect(overlay.querySelector('.modal-body').textContent).toContain(state.positions[0].name);
            cleanupAllModals();
        } finally {
            iconSpy.mockRestore();
        }
    });

    test('Round 1 Judgment Day: callers Modal.confirm/alert (CONF-01..04), Modal Poka-Yoke (W1/R1C-05) y PettyCashUI _safeReceiptUrl (W2)', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const {
            selectLoansEmployee,
            toggleAddLoanForm,
            setLoanDraftField,
            submitNewLoan
        } = await import('../modules/features/loans/LoansController.js');
        const { confirmMiniImportDates } = await import('../modules/features/attendance/MiniImportDateGuard.js');

        // CONF-01: LoansController.submitNewLoan usa SafeHtml con Modal.confirm real
        const prevShowConfirm = window.showConfirm;
        const prevAlert = window.showAlert;
        const prevNotify = window.showNotification;
        window.showConfirm = (opts) => Modal.confirm(opts);
        window.showAlert = () => {};
        window.showNotification = () => {};
        try {
            state.employees = [{
                id: 'emp-loan-1',
                key: 'emp-loan-1',
                name: 'Ada',
                number: '001',
                active: true,
                loans: [{
                    id: 'l-sim',
                    seq: 1,
                    principal: 500,
                    startDate: '2026-07-01',
                    status: 'active',
                    payments: [],
                    installments: [],
                    concept: 'A & B <img src=x onerror=alert(1)>',
                    interestRate: 0,
                    updatedAt: 1
                }]
            }];
            state.loansLedger = null;
            selectLoansEmployee('emp-loan-1');
            toggleAddLoanForm();
            setLoanDraftField('principal', 500);
            setLoanDraftField('startDate', '2026-07-02');
            submitNewLoan();
            let overlay = document.body.querySelector('.modal-overlay');
            expect(overlay).not.toBeNull();
            assertNoInjectedXss(overlay);
            expect(overlay.querySelector('.modal-body br')).not.toBeNull();
            expect(overlay.querySelector('.modal-body').textContent).toContain('A & B <img src=x onerror=alert(1)>');
            expect(overlay.querySelector('.modal-body').textContent).not.toContain('<br>');
            expect(overlay.querySelector('.modal-body').textContent).not.toContain('&amp;');
            cleanupAllModals();
        } finally {
            window.showConfirm = prevShowConfirm;
            window.showAlert = prevAlert;
            window.showNotification = prevNotify;
            state.loansLedger = null;
        }

        // CONF-02: MiniImportDateGuard.confirmMiniImportDates (nivel confirm + hireIssues) sin tags literales ni doble escape
        const oldDate = '2026-08-01';
        const today = new Date('2026-09-29T10:00:00');
        const confirmP = confirmMiniImportDates(
            [{ date: oldDate, employeeIds: ['e-mini'] }],
            {
                today,
                employees: [{ id: 'e-mini', number: '34', name: "O'Connor & <img src=x onerror=1>", hireDate: '2026-09-01' }]
            }
        );
        let miniOv = document.body.querySelector('.modal-overlay');
        expect(miniOv).not.toBeNull();
        assertNoInjectedXss(miniOv);
        expect(miniOv.querySelector('.modal-body strong')).not.toBeNull();
        expect(miniOv.querySelector('.modal-body li')).not.toBeNull();
        expect(miniOv.querySelector('.modal-body').textContent).toContain("O'Connor & <img src=x onerror=1>");
        expect(miniOv.querySelector('.modal-body').textContent).not.toMatch(/<strong>|<li>|&amp;|&#39;/);
        miniOv.querySelector('[data-modal-close]').click();
        await confirmP;
        cleanupAllModals();

        // CONF-03 & CONF-04: js/app.js usa _safeHtmlTag y sin escapeHTML redundante en ambos Modal.confirm
        const repoRoot = path.resolve(process.cwd());
        const appJs = fs.readFileSync(path.join(repoRoot, 'js/app.js'), 'utf8');
        const sanitizeIdx = appJs.indexOf('Saneamiento de datos completado');
        expect(sanitizeIdx).toBeGreaterThan(-1);
        const sanitizeBlock = appJs.slice(sanitizeIdx, sanitizeIdx + 420);
        expect(sanitizeBlock).toMatch(/_safeHtmlTag`/);
        expect(sanitizeBlock).not.toMatch(/escapeHTML\s*\(/);

        const mismatchIdx = appJs.indexOf('async function handleLocalOwnerMismatch');
        expect(mismatchIdx).toBeGreaterThan(-1);
        const mismatchBlock = appJs.slice(mismatchIdx, mismatchIdx + 800);
        expect(mismatchBlock).toMatch(/_safeHtmlTag`/);
        expect(mismatchBlock).not.toMatch(/escapeHTML\s*\(/);

        const safeMismatchP = Modal.confirm({
            title: '🔐 Test',
            message: html`Sesión <b>${'a&b@x.com<script>1</script>'}</b>.<br><br>Fin.`
        });
        const mismatchOv = document.body.querySelector('.modal-overlay');
        assertNoInjectedXss(mismatchOv);
        expect(mismatchOv.querySelector('.modal-body b')?.textContent).toBe('a&b@x.com<script>1</script>');
        expect(mismatchOv.querySelector('.modal-body br')).not.toBeNull();
        mismatchOv.querySelector('[data-modal-close]').click();
        await safeMismatchP;
        cleanupAllModals();

        // W1 / R1C-05: Object.create(null) no lanza TypeError y Modal.prompt limpia tags SafeHtml en aria-label
        const nullProtoTitle = Object.create(null);
        const nullProtoMsg = Object.create(null);
        const nullProtoCls = Object.create(null);
        const npAlert = Modal.alert({ title: nullProtoTitle, message: nullProtoMsg });
        cleanupAllModals();
        await Promise.race([npAlert, Promise.resolve()]);
        expect(() => new Modal({
            title: 'T',
            content: 'C',
            buttons: [{ text: 'Ok', class: nullProtoCls }]
        }).open()).not.toThrow();
        cleanupAllModals();

        const promptP = Modal.prompt({ title: '', message: html`<b>Dato</b>` });
        const promptInput = document.body.querySelector('.modal-overlay input');
        expect(promptInput?.getAttribute('aria-label')).toBe('Dato');
        document.body.querySelector('.modal-overlay [data-modal-close]').click();
        await promptP;
        cleanupAllModals();

        // W2: PettyCashUI._safeReceiptUrl exige https?:// y pcViewReceipt rechaza URL vacía cuando no es preview
        const pettySrc = fs.readFileSync(path.join(repoRoot, 'js/modules/features/pettycash/PettyCashUI.js'), 'utf8');
        const reMatch = pettySrc.match(/function _safeReceiptUrl[\s\S]*?return\s+\/(.+?)\/i\.test\(s\)/);
        expect(reMatch).not.toBeNull();
        expect(reMatch[1]).toContain('https?:\\/\\/');
        const urlRegex = new RegExp(reMatch[1], 'i');
        expect(urlRegex.test('http:evil.com')).toBe(false);
        expect(urlRegex.test('javascript:alert(1)')).toBe(false);
        expect(urlRegex.test('https://example.com/r.pdf')).toBe(true);
        expect(urlRegex.test('blob:https://app.test/123')).toBe(true);
        expect(urlRegex.test('data:image/png;base64,iVBORw==')).toBe(true);
        expect(pettySrc).toMatch(/const safeSourceUrl = _safeReceiptUrl\(source\);\s*if\s*\(\s*!safeSourceUrl/);
    });
});
