import { Header } from '../modules/ui/Header.js';
import { accountShortcuts, logoSource } from '../modules/ui/HeaderMenus.js';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    delete window._systemAlerts;
    delete window.closeModal;
    delete window.exportData;
    delete window.openP2PRosterTransfer;
    delete window.currentUser;
});

test.each([null, { displayName: 'Ana Pérez' }])('Cuenta conserva las acciones locales con usuario %j', user => {
    window.currentUser = user;
    window.closeModal = jest.fn();
    window.exportData = jest.fn();
    window.openP2PRosterTransfer = jest.fn();
    document.body.innerHTML = Header({ companyName:'SA' }) + accountShortcuts();
    expect(document.querySelector('.header [data-header-action="export-data"]')).toBeNull();
    document.querySelector('.sa-shortcuts [data-header-action="open-p2p-transfer"]').click();
    document.querySelector('.sa-shortcuts [data-header-action="export-data"]').click();
    expect(window.closeModal).toHaveBeenCalledTimes(2);
    expect(window.openP2PRosterTransfer).toHaveBeenCalledTimes(1);
    expect(window.exportData).toHaveBeenCalledTimes(1);
});

test('La campana responde al estado de Mini y a los errores de sincronización', async () => {
    document.body.innerHTML = Header({});
    const bell = document.querySelector('.sa-bell');
    expect(bell.dataset.level).toBe('info');
    const mini = document.querySelector('[data-p2p-header-badge]');
    mini.hidden = false;
    mini.textContent = '2';
    await Promise.resolve();
    expect(bell.dataset.level).toBe('review');
    document.querySelector('.header-right').insertAdjacentHTML('afterbegin','<span data-role="sync-badge" data-state="error"></span>');
    await Promise.resolve();
    expect(bell.dataset.level).toBe('urgent');
    expect(bell.textContent.trim()).toBe('2');
});

test('El logo solo admite el PNG guardado por empresa', () => {
    localStorage.setItem('sa:header-logo:A','javascript:alert(1)');
    expect(logoSource('A')).toBe('./icon.svg');
    localStorage.setItem('sa:header-logo:A','data:image/png;base64,AAAA');
    expect(logoSource('A')).toBe('data:image/png;base64,AAAA');
    expect(logoSource('B')).toBe('./icon.svg');
});

test('Leer un aviso no descarta las revisiones de Mini', () => {
    document.body.innerHTML = Header({});
    const mini = document.querySelector('[data-p2p-header-badge]');
    mini.hidden = false;
    mini.textContent = '1';
    const proto = Object.getPrototypeOf(document.createElement('dialog'));
    const original = proto.showModal;
    proto.showModal = function () { this.open = true; };
    try {
        document.querySelector('.sa-bell').click();
        const toggle = document.querySelector('dialog [data-read]');
        toggle.click();
        expect(document.querySelector('.sa-bell').dataset.level).toBe('info');
        expect(mini.textContent).toBe('1');
        toggle.click();
        expect(document.querySelector('.sa-bell').dataset.level).toBe('review');
    } finally {
        if (original) proto.showModal = original;
        else delete proto.showModal;
    }
});

test('Integración, personal, obras, préstamos y versiones conviven y se actualizan sin descartar datos', async () => {
    const { connectHeaderNotices, refreshNotices, refreshLoanNotices } = require('../modules/ui/HeaderMenus.js');
    const proto = Object.getPrototypeOf(document.createElement('dialog'));
    const original = {showModal:proto.showModal,close:proto.close};
    proto.showModal = function () { this.setAttribute('open',''); };
    proto.close = function () { this.removeAttribute('open'); };
    jest.useFakeTimers();
    try {
        const snapshot = {enabled:true,totalPendingCount:1,pendingEmployeeCount:0,diagnosticReadErrors:[]};
        const openLoan = jest.fn();
        window._systemAlerts = { shouldShowDuplicateAlert:()=>true, currentConflicts:2, renderProjectAlertButton:()=>true, projectPairs:1 };
        document.body.innerHTML = Header({});
        connectHeaderNotices({
            scope:()=> 'demo', reconciliation:()=>snapshot, version:()=> '9.0.0',
            loans:async()=>[{key:'dup',title:'Posibles registros repetidos',sub:'2 préstamos'}],openLoan
        });
        refreshLoanNotices();
        await jest.advanceTimersByTimeAsync(300);
        const bell = document.querySelector('.sa-bell');
        bell.click();
        const dialog = document.querySelector('dialog');
        expect(document.querySelector('.r07-recon-banner')).toBeNull();
        expect(dialog.querySelector('[data-app-fn="openProjectReconciliation"]').textContent).toContain('Revisar 1 problema');
        expect(dialog.querySelector('[data-app-fn="openAvailableRelease"]').textContent).toContain('9.0.0');
        expect(dialog.querySelectorAll('[data-alerts-action]')).toHaveLength(2);
        expect(bell.textContent.trim()).toBe('5');
        expect(bell.dataset.level).toBe('urgent');
        dialog.querySelector('[data-all]').click();
        expect(bell.textContent.trim()).toBe('');
        expect(snapshot.totalPendingCount).toBe(1);
        dialog.querySelector('[data-all]').click();
        expect(bell.textContent.trim()).toBe('5');
        snapshot.totalPendingCount = 0;
        refreshNotices();
        expect(dialog.querySelector('[data-app-fn="openProjectReconciliation"]')).toBeNull();
        dialog.querySelector('[data-loan-notice]').click();
        expect(openLoan).toHaveBeenCalledWith('dup');
    } finally {
        Object.assign(proto,original);
        connectHeaderNotices({});
        jest.useRealTimers();
    }
});
