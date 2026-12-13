# Diseño Técnico: Run 2 — CSP Doble Cabecera (`2-C`) y Cero Handlers Inline

## 1. Arquitectura de Cabeceras CSP (`Decisión #2 = 2-C` en `_headers`)

### 1.1 Comportamiento en Cloudflare Pages y `_headers`
Cloudflare Pages emite múltiples cabeceras bajo el bloque `/*` cuando tienen distinto nombre (`Content-Security-Policy` y `Content-Security-Policy-Report-Only`), por lo que el navegador evalúa ambas políticas en paralelo:
1. **`Content-Security-Policy` (Enforcing):** bloquea realmente cualquier `<script>` inline, `on*=` inline, `eval()`, `javascript:` URL y la antigua IP privada dev HTTP (`http://100.91.16.14:5678/...`), manteniendo temporalmente `'unsafe-inline'` en `style-src` para cero roturas visuales antes de Run 3 (`#426`).
2. **`Content-Security-Policy-Report-Only` (Telemetría):** nunca bloquea al usuario, pero retira `'unsafe-inline'` también de `style-src` (`style-src 'self' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com`), midiendo en consola las violaciones CSS inline que se cerrarán progresivamente entre Runs 3 y 10.

### 1.2 Ajuste crítico en `js/tests/HeadersFileTests.js`
Actualmente `HeadersFileTests.js:78-82` define:
```js
const m = src.match(/Content-Security-Policy(?:-Report-Only)?:\s*(.+)/i);
```
Ese regex lee **únicamente la primera coincidencia**. En Run 2D, `HeadersFileTests.js` debe evolucionar a dos lectores explícitos:
- `readEnforcingCsp()` → captura `^\s*Content-Security-Policy:\s*(.+)$/mi`
- `readReportOnlyCsp()` → captura `^\s*Content-Security-Policy-Report-Only:\s*(.+)$/mi`
Así las suites existentes validan todas las directivas en `enforcing`, y nuevas aserciones comprueban que `enforcing` prohíbe `'unsafe-inline'`/`'unsafe-eval'` en `script-src` + `100.91.16.14`, mientras `report-only` prohíbe `'unsafe-inline'` tanto en `script-src` como en `style-src`.

---

## 2. Extracción de Scripts de `index.html` y Grafo `sw-precache`

`scripts/sw-precache.cjs` ya detecta automáticamente `<script src="...">` desde `index.html` (`SCRIPT_SRC_RE`), y si son `<script type="module">` camina también sus imports relativos (`walkModule`).

| Bloque actual en `index.html` | Archivo destino recomendado | Tipo en `index.html` | Notas técnicas |
| :--- | :--- | :--- | :--- |
| `L16-72`: `window.onerror` / `onunhandledrejection` + fallback DOM `#critical-system-error` | `js/boot-error-guard.js` | `<script src="js/boot-error-guard.js"></script>` | Script clásico síncrono en `<head>` antes del resto de scripts; DOM puro (`REQ-R1B-06`, 0 imports, 0 `innerHTML`, 0 `onclick`). |
| `L147-173`: cargador `?test` de `js/tests/*.js` | `js/test-loader.js` | `<script type="module" src="js/test-loader.js"></script>` | Al conservar los paths de test dentro del array (no son `import`/`export` estáticos ni dinámicos), `sw-precache.cjs` NO mete `js/tests/*` en el precache. Verificar tras `npm run sw:precache`. |
| `L176-181`: registro de `./sw.js` con `updateViaCache: 'none'` | `js/sw-register.js` | `<script type="module" src="js/sw-register.js"></script>` | Preservar exactamente `updateViaCache: 'none'` y cero lógica competitiva con `AppUpdates`. |

**Importante:**
- Tras crear estos archivos, ejecutar `npm run sw:precache && npm run build` y confirmar que `./js/boot-error-guard.js`, `./js/test-loader.js` y `./js/sw-register.js` quedan en `sw-precache-manifest.js` y en `dist/`, sin incluir `js/tests/*`.
- Verificar si `dist/` copia `js/boot-error-guard.js`, `js/test-loader.js` y `js/sw-register.js` (como `scripts/build.cjs` copia todo excepto `EXCLUDED` y solo rebundling `js/app.js`, los scripts referenciados directo desde `index.html` se copian intactos a `dist/js/`). Comprobar también en `test:pwa-launch`.

---

## 3. Patrón de Delegación Segura y Sustitución de Hover

### 3.1 Cero despacho abierto (`window[dataset]`)
- `js/app.js:340-351` tiene un mecanismo legacy `data-app-fn`. Para nuevos manejadores migrados en Run 2:
  - En módulos encapsulados (p. ej. `SettingsUI.js` que ya usa `data-settings-action`, `Loans`, `Payroll`, `PettyCash`, `Notes`, `Employees`): registrar listeners sobre el contenedor montado o documento con mapas explícitos `const ACTIONS = new Map(...)` / `Object.hasOwn(HANDLERS, action)` que invoquen funciones importadas o callbacks concretos.
  - Si se usa delegación central en `js/app.js`, registrar handlers en un mapa explícito (`_APP_SPECIAL_ACTIONS` o `APP_DELEGATED_ACTIONS` allowlist) para `click`/`input`/`change`/`submit` en lugar de introducir llamadas arbitrarias a propiedades de `window`.
- Coercionar e validar argumentos desde `dataset` (no confiar en strings arbitraros).
- Mantener toda función auxiliar `≤60` líneas (NASA Power of 10) y `0` escrituras directas nuevas a `state` (`npm run lint:state`, baseline máximo `336`, actual `332`).

### 3.2 Casos especiales que requieren cuidado explícito
1. **`onerror` en `<img>` (`Header.js` 1, `SettingsDataTab.js` 1, `OnboardingView.js` 3 = `5` casos):**
   - El evento `error` de `<img>` **NO burbujea** (`bubbles: false`).
   - Registrar **un listener global en fase de captura**:
     `document.addEventListener('error', handler, true)`
   - En el HTML usar atributos declarativos (`data-img-fallback="remove"` o `data-img-fallback="hide"`). El listener comprueba `event.target instanceof HTMLImageElement` (o `tagName === 'IMG'`) y aplica `target.remove()` o `target.style.display = 'none'`.
2. **`onmouseover` / `onmouseout` (`60` atributos totales: `js/app.js`, `ExportMenu.js`, `HolidayService.js`, `LoansLedger.js`, `ProfileTabs.js`, `PayrollUI.js`):**
   - **No** convertirlos en listeners `mouseover`/`mouseout` JS salvo necesidad funcional; reemplazarlos por **clases CSS `:hover`** equivalentes (revisando qué estilos inline previos necesitan prioridad o transición y manteniendo CSS limpio sin abuso de `!important`).
3. **`onsubmit="return false"` (`PayrollAdjustmentScheduled.js`, `ProjectCreateUI.js`):**
   - Reemplazar por `<form ... data-prevent-submit="1">` (o listener en el controlador del modal/vista) llamando `e.preventDefault()` en un listener delegado de `submit`.
4. **`onfocusin` (`PettyCashReceiptEditor.js`):**
   - `focusin` **SÍ burbujea**. Registrar `addEventListener('focusin', ...)` en el contenedor `.pcn-body` o documento filtrando `.closest('[data-pcn-body]')` (según ciclo de vida de `PettyCashReceiptEditor`).
5. **Re-renders frecuentes con `<input type="text|search|number">` (`oninput`):**
   - Preservar exactamente el patrón de debounce / focus / preservación de selección existente en cada módulo (`LoansLedger`, `EmployeesUI`, `PettyCashUI`, `LoanPortfolioList`, `SearchComponent`, `NotesCenter`).

---

## 4. Catálogo Exacto de Tests Acoplados a Migrar (`8` suites + `HeadersFileTests`)

| Suite | Línea / Contrato actual | Cómo migrar (`Verde → Rojo → Verde`) |
| :--- | :--- | :--- |
| `js/tests/Slice1BXssRegression.test.js` | `L483-512` extrae `<script>` inline de `index.html` y hace `new Function(...)` | Leer `js/boot-error-guard.js`, verificar en `index.html` que NO hay `<script>` inline con código y que carga `js/boot-error-guard.js`, manteniendo el test de DOM puro y anti-duplicado. |
| `js/tests/NotificationActionsTests.js` | `L285-289` busca `updateViaCache: 'none'` dentro de `INDEX_SRC` | Verificar que `index.html` referencia `js/sw-register.js` y que `js/sw-register.js` contiene `updateViaCache: 'none'` sin aviso duplicado. |
| `js/tests/PettyCashScreenWiring.test.js` | `L187` aserta `select[data-pcn-period].getAttribute('onchange')` | Verificar que `select[data-pcn-period]` carece de `onchange` inline y que al despachar `change` real con un valor se invoca `pcSelectPeriod` / cambia el periodo. |
| `js/tests/PettyCashReceiptEditor.test.js` | `L273-274` aserta `body.getAttribute('onchange')` y `getAttribute('onfocusin')` | Verificar ausencia de `onchange`/`onfocusin` y despachar eventos `change` y `focusin` reales sobre un campo hijo comprobando que invoca `pcEditorTouch` / `pcEditorFocusIn`. |
| `js/tests/PettyCashScreen.test.js` | `L59` aserta `input.getAttribute('onchange')` | Verificar ausencia de `onchange` inline y despachar `change` real sobre el `<input type="file">` comprobando invocación a `pcCameraBatchPhoto`. |
| `js/tests/SettingsBehaviorRegressions.test.js` | `L57` ejecuta `new Function(img.getAttribute('onerror'))` | Verificar ausencia de `onerror=` en `img` y activar el listener de captura real (`SettingsUI` / boot) despachando `img.dispatchEvent(new Event('error'))` dos veces y verificando fallback de iniciales `AP`. |
| `js/tests/IconSetCommitTests.js` | `L58` hace regex `/onchange="commitIconSet\(this\.value\)"/` sobre `GENERAL_TAB_SRC` | Montar/simular el select `#iconSet` sin atributo `onchange`, despachar `change` real y comprobar llamada a `commitIconSet(value)`. |
| `js/tests/AuthHeaderTests.js` | `L94` hace regex `/onerror="this\.remove\(\)"/` sobre HTML de `Header` | Verificar el atributo declarativo de fallback en `<img>` (p. ej. `data-img-fallback="remove"`), ausencia de `onerror=` y que al despachar `error` con el listener en captura el `<img>` se elimina del DOM revelando iniciales. |

---

## 5. Coordinación de Rama, Hooks y Versionado

- **PR `#422` (`feat/desktop-menu-only-20261207`)**: está en conflicto por `AppVersion.js` tras Run 1; en `js/app.js` solo toca `L214` y `L4365-4496`. Run 2 no debe editar esas líneas.
- **Hooks y release (`scripts/release-manifest.cjs` + `.githooks/pre-commit`)**:
  - Al tocar código de aplicación (`_headers`, `index.html`, `js/**/*.js`), subir `APP_VERSION` en `js/modules/config/AppVersion.js` respecto a `origin/pre-produccion` (`1.7.170` → `1.7.171`, o superior si cambió antes en remoto) y añadir la entrada en `CHANGELOG[0]` (sin modificar entradas históricas `1.7.170`, `1.7.169`, etc.).
  - Antes de cada `git commit`: `npm run sw:precache && npm run build`.
  - Después de cada `git commit` (porque `.githooks/pre-commit` estampa `CACHE_VERSION` y `BUILD` solo en el índice sin modificar el working tree): ejecutar `git checkout -- sw.js js/modules/config/BuildInfo.js && npm run build`.
