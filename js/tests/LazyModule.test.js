import { createLazyModule, createLazyView, renderLazyStatus } from '../modules/utils/LazyModule.js';

test('REQ-R4B-01: comparte una carga en curso y conserva su resultado', async () => {
    const module = { open() {} };
    const load = jest.fn().mockResolvedValue(module);
    const lazy = createLazyModule(load);
    const first = lazy.load();
    expect(lazy.load()).toBe(first);
    expect(await first).toBe(module);
    expect(lazy.peek()).toBe(module);
    expect(await lazy.load()).toBe(module);
    expect(load).toHaveBeenCalledTimes(1);
});

test('REQ-R4B-01: libera un fallo y permite reintentar', async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error('caído')).mockResolvedValue({ value: 4 });
    const lazy = createLazyModule(load);
    await expect(lazy.load()).rejects.toThrow('caído');
    expect(lazy.peek()).toBeUndefined();
    await expect(lazy.load()).resolves.toEqual({ value: 4 });
    expect(load).toHaveBeenCalledTimes(2);
});

test('REQ-R4B-01: anuncia carga y error con acción permitida y escapada', () => {
    const host = document.createElement('div');
    host.innerHTML = String(renderLazyStatus({ title: '<img src=x>', failed: true, retry: 'retryPayrollTab' }));
    expect(host.querySelector('[role="status"][aria-live="polite"]').textContent).toContain('<img src=x>');
    expect(host.querySelector('img')).toBeNull();
    const action = host.querySelector('[data-ui-click="retryPayrollTab"]');
    expect(action.textContent).toContain('Reintentar');
    expect([...action.classList]).toEqual(expect.arrayContaining(['btn', 'btn-secondary', 'lazy-module-retry']));
});

test('REQ-R4C-01: una pestaña reintenta por la acción delegada tras un fallo', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const lazy = createLazyModule(jest.fn().mockRejectedValueOnce(new Error('sin chunk')).mockResolvedValue({ content: 'Vista' }));
    const rerender = jest.fn();
    const view = createLazyView({ lazy, view: module => module.content, rerender, title: 'Reportes', retry: 'testRetryReports' });
    try {
        expect(view()).toContain('Cargando');
        await expect(lazy.load()).rejects.toThrow('sin chunk');
        document.body.innerHTML = view();
        expect(document.body.textContent).toContain('No se pudo abrir');
        document.querySelector('[data-ui-click="testRetryReports"]').click();
        await lazy.load();
        expect(view()).toBe('Vista');
        expect(rerender).toHaveBeenCalled();
    } finally {
        warn.mockRestore();
        document.body.replaceChildren();
    }
});

test('REQ-R4B-01: una descarga de módulo fallida ofrece recargar el documento', async () => {
    const error = new TypeError('Failed to fetch dynamically imported module: https://example.test/js/chunks/mod.js');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const lazy = createLazyModule(jest.fn().mockRejectedValue(error));
    const reload = jest.fn();
    const view = createLazyView({ lazy, view: () => '', rerender: jest.fn(), title: 'Nómina', retry: 'testReloadPayroll', reload });
    try {
        view();
        await expect(lazy.load()).rejects.toBe(error);
        document.body.innerHTML = view();
        const action = document.querySelector('[data-ui-click="testReloadPayroll"]');
        expect(action.textContent).toContain('Recargar y reintentar');
        action.click();
        expect(reload).toHaveBeenCalledTimes(1);
    } finally {
        warn.mockRestore();
        document.body.replaceChildren();
    }
});
