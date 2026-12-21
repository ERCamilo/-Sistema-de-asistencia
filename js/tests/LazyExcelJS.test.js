describe('LazyExcelJS', () => {
    let ensureExcelJSLoaded;
    let isExcelJSReady;

    beforeEach(() => {
        jest.resetModules();
        ({ ensureExcelJSLoaded, isExcelJSReady } = require('../modules/utils/LazyExcelJS.js'));
    });

    afterEach(() => {
        delete window.ExcelJS;
        document.head.querySelectorAll('script[src*="/exceljs/"]').forEach(script => script.remove());
    });

    test('shares one pinned browser bundle between callers', async () => {
        const pending = ensureExcelJSLoaded();
        expect(ensureExcelJSLoaded()).toBe(pending);
        const scripts = document.head.querySelectorAll('script[src*="/exceljs/"]');
        expect(scripts).toHaveLength(1);
        expect(scripts[0].src).toBe('https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js');
        expect(scripts[0].integrity).toMatch(/^sha384-/);
        expect(scripts[0].crossOrigin).toBe('anonymous');
        window.ExcelJS = { Workbook: class {} };
        scripts[0].dispatchEvent(new Event('load'));
        await expect(pending).resolves.toBeUndefined();
        expect(isExcelJSReady()).toBe(true);
    });

    test('allows retry after a script that loads without creating a usable Workbook', async () => {
        window.ExcelJS = {};
        const first = ensureExcelJSLoaded();
        const unavailable = document.head.querySelector('script[src*="/exceljs/"]');
        unavailable.dispatchEvent(new Event('load'));
        await expect(first).rejects.toThrow('No se pudo cargar');
        expect(unavailable.isConnected).toBe(false);
        const retry = ensureExcelJSLoaded();
        expect(retry).not.toBe(first);
        window.ExcelJS.Workbook = class {};
        document.head.querySelector('script[src*="/exceljs/"]').dispatchEvent(new Event('load'));
        await expect(retry).resolves.toBeUndefined();
    });
});
