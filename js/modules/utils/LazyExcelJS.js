/**
 * 📊 LazyExcelJS — On-demand loader for the ExcelJS UMD bundle.
 *
 * ExcelJS is a ~2 MB script that takes ~1.2s to parse on a mid-range CPU.
 * Before this module it was loaded eagerly from <script src=...> in index.html,
 * which added ~5 seconds to first paint (the bundle plus its 3 anonymous IIFE
 * top-level functions showed up in DevTools Performance as the four largest
 * blocking-script entries on every page load).
 *
 * Now the <script> tag is removed and `ensureExcelJSLoaded()` injects it on
 * the first call. Subsequent calls return immediately. Concurrent calls
 * await the same in-flight promise (no duplicate loads).
 *
 * Usage:
 *   await ensureExcelJSLoaded();
 *   const workbook = new window.ExcelJS.Workbook();
 *
 * @returns {Promise<void>} resolves when window.ExcelJS is ready
 */

// 4.3.0's browser bundle can fall back to dynamic code execution. 4.4.0
// works with the production CSP; do not add unsafe-eval to load Excel.
const SCRIPT_URL = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js';
const SCRIPT_INTEGRITY = 'sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz';

let _loadPromise = null;

export function ensureExcelJSLoaded() {
    // Already loaded
    if (isExcelJSReady()) {
        return Promise.resolve();
    }
    // Load in progress — share the promise
    if (_loadPromise) {
        return _loadPromise;
    }

    _loadPromise = new Promise((resolve, reject) => {
        // ExcelJS 4.3.0 bundles regenerator-runtime, which runs:
        //   try { regeneratorRuntime = r } catch { Function('r','regeneratorRuntime = r')(r) }
        // Pre-declaring the property on window makes the strict-mode assignment
        // succeed without falling back to Function(), which CSP blocks (no 'unsafe-eval').
        if (typeof window !== 'undefined' && !Object.prototype.hasOwnProperty.call(window, 'regeneratorRuntime')) {
            window.regeneratorRuntime = undefined;
        }
        const script = document.createElement('script');
        script.src = SCRIPT_URL;
        script.async = true;
        script.integrity = SCRIPT_INTEGRITY;
        script.crossOrigin = 'anonymous';
        const fail = () => {
            script.remove();
            _loadPromise = null;
            reject(new Error('No se pudo cargar la herramienta de Excel. Comprueba la conexión y vuelve a intentar.'));
        };
        script.onload = () => {
            if (isExcelJSReady()) resolve();
            else fail();
        };
        script.onerror = fail;
        document.head.appendChild(script);
    });

    return _loadPromise;
}

/**
 * Returns true if ExcelJS is currently available in window (no network call).
 * Useful for UIs that want to conditionally render a "loading..." state.
 */
export function isExcelJSReady() {
    return typeof window !== 'undefined' && typeof window.ExcelJS?.Workbook === 'function';
}
