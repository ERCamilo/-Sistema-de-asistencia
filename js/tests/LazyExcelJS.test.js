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

    beforeEach(() => {
        jest.resetModules();
        document.head.innerHTML = '';
        delete window.ExcelJS;
        delete window.regeneratorRuntime;
    });

    test('pre-declares window.regeneratorRuntime before appending the ExcelJS script', async () => {
        const { ensureExcelJSLoaded } = await import('../modules/utils/LazyExcelJS.js');
        let hadPropertyWhenAppended = false;
        const origAppend = document.head.appendChild.bind(document.head);
        const appendSpy = jest.spyOn(document.head, 'appendChild').mockImplementation((node) => {
            hadPropertyWhenAppended = Object.prototype.hasOwnProperty.call(window, 'regeneratorRuntime');
            const appended = origAppend(node);
            queueMicrotask(() => {
                window.ExcelJS = { Workbook: function Workbook() {} };
                node.onload?.();
            });
            return appended;
        });

        try {
            await ensureExcelJSLoaded();
            expect(hadPropertyWhenAppended).toBe(true);
            expect(window.ExcelJS).toBeDefined();
        } finally {
            appendSpy.mockRestore();
        }
    });

    test('preserves an existing window.regeneratorRuntime value', async () => {
        const existing = { marker: true };
        window.regeneratorRuntime = existing;
        const { ensureExcelJSLoaded } = await import('../modules/utils/LazyExcelJS.js');

        const promise = ensureExcelJSLoaded();
        const script = document.head.querySelector('script');
        expect(window.regeneratorRuntime).toBe(existing);
        window.ExcelJS = { Workbook: function Workbook() {} };
        script.onload();
        await promise;
        expect(window.regeneratorRuntime).toBe(existing);
    });
});
