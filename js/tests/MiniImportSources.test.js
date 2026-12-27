import { MiniAttendanceImportModal } from '../modules/ui/modals/MiniAttendanceImportModal.js';

function setup(options) {
    const host = document.createElement('div');
    document.body.append(host);
    const modal = new MiniAttendanceImportModal({ saProjectId: 'obra', guardRevisionesExcel: jest.fn(), ...options }).mount(host);
    const button = name => host.querySelector(`[data-mini-action="${name}"]`);
    return { host, modal, button };
}

afterEach(() => {
    document.body.replaceChildren();
    delete navigator.clipboard;
});

test('Texto, Documento y Conectados conservan el borrador y separan el selector de archivo', async () => {
    const { host, modal } = setup();
    expect([...host.querySelectorAll('[data-mini-mode]')].map(el => el.textContent)).toEqual(['Texto', 'Documento', 'Conectados']);
    expect(host.querySelector('input[type=file]')).toBeNull();
    const textarea = host.querySelector('textarea');
    textarea.value = '002 8h';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await modal.setImportMode('document');
    expect(host.querySelector('input[type=file]').accept).toBe('.xlsx');
    expect(host.querySelector('[data-mini-mode="document"]').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('textarea')).toBeNull();
    await modal.setImportMode('connected');
    expect(host.querySelector('[data-mini-mode="connected"]').getAttribute('aria-pressed')).toBe('true');
    await modal.setImportMode('paste');
    expect(host.querySelector('textarea').value).toBe('002 8h');
});

test('Pegar texto y Borrar todo actualizan el borrador y Analizar; se ofrece pegado manual si se deniega el permiso', async () => {
    const readText = jest.fn().mockResolvedValueOnce('002 8h').mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });
    const { host, button, modal } = setup();
    button('paste-clipboard').click();
    await Promise.resolve();
    expect(host.querySelector('textarea').value).toBe('002 8h');
    expect(button('analyze').disabled).toBe(false);
    button('clear-text').click();
    expect(modal.source).toBe('');
    expect(button('analyze').disabled).toBe(true);
    button('paste-clipboard').click();
    await Promise.resolve();
    expect(host.querySelector('[role="status"]').textContent).toContain('Ctrl+V');
});

test('Documento comparte validación entre selector y drop y rechaza varios archivos', async () => {
    const { host, modal, button } = setup({ importMode: 'document' });
    const importer = jest.spyOn(modal, 'openRevisionesExcel').mockResolvedValue();
    const fileInput = host.querySelector('input[type=file]');
    const choose = jest.spyOn(fileInput, 'click');
    button('choose-excel').click();
    expect(choose).toHaveBeenCalledTimes(1);
    const file = new File(['fake'], 'revisiones.xlsx');
    Object.defineProperty(fileInput, 'files', { value: [file] });
    fileInput.dispatchEvent(new Event('change'));
    const dropZone = host.querySelector('.mini-import-excel-drop');
    for (const files of [[file], [file, file]]) {
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', { value: { files } });
        dropZone.dispatchEvent(drop);
        expect(drop.defaultPrevented).toBe(true);
    }
    expect(importer.mock.calls).toEqual([[file], [file]]);
    expect(host.textContent).toContain('un solo Excel');
});

test('Pruebas muestra un interruptor apagado, local y sin sincronización; ocultar Pruebas lo apaga', async () => {
    const { initSettingsUI, SettingsTab } = await import('../modules/ui/SettingsUI.js');
    const { setDeveloperMode, isDeveloperMode, allowsRevisionesCrossProject } =
        await import('../modules/ui/settings/DeveloperMode.js');
    const original = isDeveloperMode();
    const mockState = { settingsActiveTab: 'tests', settings: {}, employees: [], positions: [], attendance: {} };
    initSettingsUI({
        state: mockState,
        icons: { get: () => '', getAvailableSets: () => ['default'] },
        holidayService: {}, get autoSyncEnabled() { return false; }
    });
    try {
        setDeveloperMode(false);
        expect(SettingsTab()).not.toContain('revisionesCrossProjectTest');
        setDeveloperMode(true);
        document.body.innerHTML = SettingsTab();
        const control = document.querySelector('#revisionesCrossProjectTest');
        expect(control.checked).toBe(false);
        control.click();
        expect(allowsRevisionesCrossProject()).toBe(true);
        expect(control.closest('label').getAttribute('aria-checked')).toBe('true');
        expect(mockState.settings).toEqual({});
        document.body.innerHTML = SettingsTab();
        expect(document.querySelector('#revisionesCrossProjectTest').checked).toBe(true);
        setDeveloperMode(false);
        expect(allowsRevisionesCrossProject()).toBe(false);
        setDeveloperMode(true);
        expect(allowsRevisionesCrossProject()).toBe(false);
    } finally {
        setDeveloperMode(false);
        if (original) setDeveloperMode(true);
    }
});
