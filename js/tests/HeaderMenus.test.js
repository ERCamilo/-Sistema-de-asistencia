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
