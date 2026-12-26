/**
 * LazyExcelJS — verifies CSP-safe loading (pre-declaring window.regeneratorRuntime
 * before ExcelJS 4.3.0 evaluates) and retry recovery when window.ExcelJS is missing.
 */

describe('LazyExcelJS — ensureExcelJSLoaded', () => {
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

    test('resets the cached promise so a retry can succeed if window.ExcelJS was undefined on load', async () => {
        const { ensureExcelJSLoaded } = await import('../modules/utils/LazyExcelJS.js');

        const first = ensureExcelJSLoaded();
        const firstScript = document.head.querySelector('script');
        firstScript.onload();
        await expect(first).rejects.toThrow(/window\.ExcelJS is undefined/);

        const second = ensureExcelJSLoaded();
        const scripts = document.head.querySelectorAll('script');
        expect(scripts.length).toBe(2);
        window.ExcelJS = { Workbook: function Workbook() {} };
        scripts[1].onload();
        await expect(second).resolves.toBeUndefined();
    });
});
