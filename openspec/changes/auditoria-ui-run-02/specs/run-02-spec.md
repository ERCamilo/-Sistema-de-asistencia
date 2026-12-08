# Especificación SDD: Auditoría UI/UX — Run 2 (`#424`)

Vocabulario normativo conforme a RFC 2119 (`MUST`, `SHALL`, `SHOULD`, `MAY`). Toda implementación y toda prueba DEBE referenciar explícitamente el identificador `REQ-*` correspondiente.

---

## Sub-run 2A — Endurecimiento inicial `_headers`, Extracción de Scripts de `index.html` y Base de Delegación (`#424`)

### `REQ-R2A-01`: Retiro de endpoint privado HTTP de desarrollo en `_headers`
`_headers` **MUST NOT** incluir `http://100.91.16.14:5678/webhook/sa-voice-v1-dev` ni ningún host HTTP de IP privada/LAN (`10.x`, `172.16-31.x`, `192.168.x`, `100.64-127.x`) en `connect-src` ni en ninguna otra directiva CSP. Toda la lista existente de orígenes HTTPS/WSS de producción (Firebase, Google, WeatherAPI, Supabase, n8n, `wss://p2p.erlin.do`, `turn-api.erlin.do`, Cloudflare Analytics y CDNs) **MUST** preservarse intacta.

- **Scenario: Verificación estática de ausencia de IP privada en `_headers`**
  - **Given** el archivo `_headers` publicado en la raíz del repositorio
  - **When** se inspeccionan todas las cabeceras bajo `/*`
  - **Then** no **MUST** existir `100.91.16.14` ni URLs `http://` no loopback en `connect-src`.

### `REQ-R2A-02`: Extracción de los 3 `<script>` inline de `index.html` a módulos `'self'`
`index.html` **MUST NOT** contener etiquetas `<script>` con cuerpo ejecutable inline. Los 3 bloques actuales (`L16-72` fallback `window.onerror`/`onunhandledrejection`, `L147-173` cargador `?test` y `L176-181` registro del Service Worker) **MUST** moverse a archivos externos del mismo origen (`js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js`) cargados desde `index.html`:
- `js/boot-error-guard.js` **MUST** cargarse antes de otros scripts (script clásico síncrono, sin `import`/`export`), preservando el invariante `REQ-R1B-06` (construcción DOM pura sin `innerHTML`, `insertAdjacentHTML`, `document.write` ni `onclick`).
- `js/test-loader.js` **MUST** preservar la carga bajo demanda con `?test` conservando exactamente los scripts del corredor sin añadir imports no deseados al grafo de producción.
- `js/sw-register.js` **MUST** preservar `navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })`.
- `sw-precache-manifest.js` **MUST** regenerarse con `npm run sw:precache` y mantenerse sincronizado con `dist/` (`BuildScript.test.js` y `ServiceWorkerPrecacheManifest.test.js` en Verde).
- Las suites acopladas `Slice1BXssRegression.test.js` (`REQ-R1B-06`) y `NotificationActionsTests.js` (`updateViaCache: 'none'`) **MUST** actualizarse para verificar los archivos extraídos sin perder cobertura.

- **Scenario: Carga offline/online de guardias y registro SW sin `<script>` inline**
  - **Given** `index.html` procesado en `dist/` y servido bajo `script-src 'self'`
  - **When** un error temprano dispara `window.onerror` antes de cargar `Notification` y el navegador evalúa `js/sw-register.js`
  - **Then** se renderiza un único `#critical-system-error[role="alert"]` seguro sin atributos `on*`, el Service Worker se registra con `updateViaCache: 'none'`, y los 3 archivos existen en `dist/` y en `sw-precache-manifest.js`.

### `REQ-R2A-03`: Infraestructura de delegación Poka-Yoke segura
El mecanismo compartido/modular de delegación empleado para reemplazar atributos `on*=` **MUST** cumplir:
- Despacho **strictly allowlisted** (`Object.hasOwn` o `Map` con claves explícitas conocidas); **MUST NOT** introducir o ampliar resolución dinámica abierta del tipo `window[el.dataset.fn]` para nuevos handlers ni aceptar expresiones JS embebidas.
- Soporte para captura de `error` en fase de captura (`addEventListener('error', ..., true)`) para reemplazo seguro de `onerror="this.remove()"` / ocultar imágenes fallidas (`<img>`), dado que el evento `error` de recursos NO burbujea en DOM.
- Soporte limpio para `submit` con `preventDefault()` (`data-prevent-submit` o equivalente) sin `onsubmit="return false"`.
- Soporte de eventos `input`, `change`, `keydown`, `focusin` con limpieza de límites (`≤60` líneas por función, NASA Power of 10).

- **Scenario: Bloqueo de proto-pollution / despacho abierto en delegación**
  - **Given** un elemento DOM manipulado con `data-app-action="toString"` o un identificador no registrado en el mapa
  - **When** se dispara `click`, `input`, `change` o `error`
  - **Then** la delegación **MUST** ignorarlo de forma segura sin invocar métodos de `Object.prototype` ni propiedades arbitrarias de `window`.

### `REQ-R2A-04`: Páginas HTML secundarias limpias
`privacy.html` y `delete-account.html` **MUST** mantener `0` bloques `<script>` inline y `0` atributos `on*=`.

---

## Sub-run 2B — Migración en `js/app.js`, Préstamos y `ExportMenu` (`103` handlers, `#424`)

### `REQ-R2B-01`: `js/app.js` (34) y `ExportMenu.js` (16) sin handlers inline
- `js/app.js` **MUST** migrar sus **34** atributos inline (`onmouseover`, `onmouseout`, `onchange`, `oninput` en `L2728`, `L3212-3594`, `L4884-4892`, `L6971-7056`, `L7615`) a clases CSS `:hover` y delegación por `data-*` + registro explícito, **SIN** introducir escrituras directas nuevas a `state` (`npm run lint:state`) y **SIN** modificar las regiones del PR `#422` (`L214`, `L4365-4496`).
- `js/modules/features/export/ExportMenu.js` **MUST** sustituir sus **16** pares `onmouseover`/`onmouseout` por clases CSS `:hover` con estilos visuales equivalentes.

- **Scenario: Edición de deducciones, bonos, adelantos, horas y puestos tras migrar `js/app.js`**
  - **Given** las vistas renderizadas por `js/app.js` (deducciones, bonos, adelantos, asistencia avanzada, modal de horas por puesto)
  - **When** el usuario cambia radios/inputs/selects o pasa el puntero sobre botones
  - **Then** las funciones correspondientes se ejecutan con los argumentos e índices correctos, no existen atributos `on*=` en el DOM resultante, y `ExportMenu` conserva hover vía CSS.

### `REQ-R2B-02`: Módulos de Préstamos (`53` handlers) sin atributos `on*=`
Los 5 archivos de Préstamos **MUST** quedar con `0` atributos inline `on*=`:
- `LoansLedger.js` (`30`: `oninput`, `onclick`, `onchange`, `onmouseover`, `onmouseout`)
- `LoanAccountView.js` (`10`: `onchange`, `oninput`)
- `LoanExportPanel.js` (`7`: `onchange`)
- `LoanHistoryPanel.js` (`3`: `2` `onchange` + `1` `onkeydown` en `.loan-history__snapshot`)
- `LoanPortfolioList.js` (`3`: `1` `oninput` + `2` `onchange`)

- **Scenario: Flujo completo de Préstamos y atajo de teclado en historial**
  - **Given** los módulos de Préstamos montados bajo CSP estricto
  - **When** se busca un empleado, se aplican filtros de monto/fecha, se editan montos/fechas de préstamo o abono, se configura exportación y se pulsan teclas de navegación en `.loan-history__snapshot`
  - **Then** todos los controles responden idénticamente mediante listeners delegados y **MAY** prescindir por completo de `on*=`.

### `REQ-R2B-03`: Preservación de `SafeHtml`, estado y métricas Chromium en Préstamos
Todas las plantillas tocadas en 2B **MUST** mantener el escape Poka-Yoke de Run 1 (`html\`...\`` / `escapeAttr()`) y pasar sin regresiones `npm run test:loans-load-time` y `npm run test:loan-history-layout`.

---

## Sub-run 2C — Migración en Nómina, Caja Chica, Empleados, Asistencia y Perfil (`55` handlers, `#424`)

### `REQ-R2C-01`: Nómina (`20` handlers) sin atributos `on*=` y estable en Chromium
`PayrollUI.js` (`18`), `PayrollAdjustmentScheduled.js` (`1` `onsubmit`) y `PayrollLoansDesktop.js` (`1` `onchange`) **MUST** quedar con `0` atributos inline `on*=`, manteniendo envío controlado en el formulario de ajustes programados (`e.preventDefault()`) y pasando `test:payroll-controls`, `test:payroll-filter` y `test:payroll-history-print`.

### `REQ-R2C-02`: Caja Chica (`18` handlers, incl. `onfocusin`) y migración de suites acopladas
`PettyCashUI.js` (`13`), `PettyCashReceiptEditor.js` (`4`: `3` `onchange` + `1` `onfocusin`) y `PettyCashScreen.js` (`1` `onchange`) **MUST** quedar con `0` atributos `on*=`.
- Las 3 suites acopladas (`PettyCashScreenWiring.test.js:187`, `PettyCashReceiptEditor.test.js:273-274`, `PettyCashScreen.test.js:59`) **MUST** actualizarse en ciclo `Verde → Rojo → Verde` para verificar comportamiento real de eventos delegados (y `focusin` en `.pcn-body`) en lugar de leer `getAttribute('onchange')`/`getAttribute('onfocusin')`.
- Deben pasar `test:pettycash-search` y `test:photo-viewer`.

- **Scenario: Edición de factura con foco y carga de comprobante**
  - **Given** `.pcn-body` en `PettyCashReceiptEditor` y los selectores de archivo de cámara/galería en Caja Chica
  - **When** se cambia un campo, entra el foco en un input hijo (`focusin`) o se selecciona una foto en `<input type="file">`
  - **Then** `pcEditorTouch`, `pcEditorFocusIn` y los manejadores de archivos se invocan sin atributos `on*=` en el HTML.

### `REQ-R2C-03`: Empleados, Asistencia y Perfil (`17` handlers)
`EmployeesUI.js` (`7`), `HolidayService.js` (`6` hover) y `ProfileTabs.js` (`4` hover) **MUST** migrar sus **17** atributos `on*=` (delegación para búsqueda/filtros de personal/puestos y clases CSS `:hover` para feriados y perfil) conservando intacto el blindaje XSS de Run 1.

---

## Sub-run 2D — Migración Restante (`22` handlers), Doble Cabecera CSP (`2-C`) y Validación Real (`#424`)

### `REQ-R2D-01`: Cierre de los 10 archivos JS restantes (`22` handlers) y 3 suites acopladas
Los 10 archivos siguientes **MUST** quedar con `0` atributos `on*=`:
- Configuración (`11`): `SettingsDataTab.js` (`6`: `1` `onerror` avatar + `5` `onchange`), `SettingsCalendarTab.js` (`3` `onchange`), `SettingsGeneralTab.js` (`2`: `1` `onclick` botón ver/ocultar API key + `1` `onchange` `#iconSet`).
- Avatar / Onboarding (`4`): `OnboardingView.js` (`3` `onerror`), `Header.js` (`1` `onerror`).
- Notas, Búsqueda y Proyectos (`7`): `NoteEditorModal.js` (`2`), `VoiceNoteModal.js` (`2`), `NotesCenter.js` (`1`), `SearchComponent.js` (`1`), `ProjectCreateUI.js` (`1` `onsubmit`).
- Las 3 suites acopladas (`SettingsBehaviorRegressions.test.js:57`, `IconSetCommitTests.js:58`, `AuthHeaderTests.js:94`) **MUST** actualizarse para ejercitar el comportamiento real (p. ej. evento `error` en captura sobre `<img>`, cambio de `iconSet` vía delegación/listener) sin requerir `onerror=`/`onchange=` inline en el HTML.

- **Scenario: Fallo de carga de avatar en Header, SettingsDataTab y OnboardingView bajo CSP estricto**
  - **Given** un `<img>` de avatar o logo con fallo de carga sin atributo `onerror=`
  - **When** se despacha el evento `error` en el elemento `<img>`
  - **Then** el listener en fase de captura (`useCapture = true`) ejecuta la acción declarada (`remove` o `display='none'`), revelando las iniciales de respaldo.

### `REQ-R2D-02`: Promoción CSP bajo Decisión #2 = `2-C` en `_headers`
Bajo la sección `/*` de `_headers`, **MUST** coexistir ambas cabeceras:
1. **`Content-Security-Policy` (Enforcing):**
   - `default-src 'self'`
   - `script-src`: `'self'` y los orígenes externos legítimos ya auditados (`https://www.gstatic.com https://apis.google.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://static.cloudflareinsights.com`), **SIN `'unsafe-inline'` ni `'unsafe-eval'`**.
   - `style-src`: conserva `'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com` temporalmente hasta Runs 3–10.
   - `connect-src`: **SIN `http://100.91.16.14:5678/webhook/sa-voice-v1-dev`**, preservando el resto de orígenes HTTPS/WSS existentes.
   - Resto de directivas (`font-src`, `img-src`, `frame-src`, `worker-src`, `manifest-src`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`) intactas.
2. **`Content-Security-Policy-Report-Only` (Telemetría para Runs 3–10):**
   - Directivas espejo de la cabecera enforcing, pero **retirando `'unsafe-inline'` de `style-src`** (sin `'unsafe-inline'` ni en `script-src` ni en `style-src`) para reportar en consola/navegador únicamente los estilos inline pendientes de migrar en Runs 3–10.

### `REQ-R2D-03`: Pruebas de contrato CSP y guardia permanente anti-regresión
- `js/tests/HeadersFileTests.js` **MUST** validar de forma independiente `Content-Security-Policy` (exigiendo ausencia de `'unsafe-inline'`, `'unsafe-eval'` en `script-src` y ausencia de `100.91.16.14` en `connect-src`) y `Content-Security-Policy-Report-Only` (exigiendo ausencia de `'unsafe-inline'` tanto en `script-src` como en `style-src`).
- Se **MUST** añadir una suite permanente (p. ej. `js/tests/Run2CspCompliance.test.js`) que falle en CI si reaparece:
  - cualquier `<script>` inline con código en `.html` publicados (`index.html`, `privacy.html`, `delete-account.html`),
  - cualquier atributo DOM `on*=` o URL `href="javascript:"` en módulos bajo `js/` (excluyendo `js/tests/`),
  - cualquier patrón `eval(`, `new Function(` o `setTimeout/setInterval` con string en producción.

### `REQ-R2D-04`: Validación real en Chromium con cabeceras `_headers` aplicadas
- Una comprobación en Chromium real (`/usr/bin/google-chrome`, e2e local en `dist/` sirviendo las cabeceras de `_headers`) **MUST** confirmar **0 eventos `securitypolicyviolation`** en `script-src` / `script-src-elem` / `script-src-attr` al arrancar e interactuar con la app.
- Todos los gates del repo **MUST** pasar al cierre del Run: `npm test -- --silent` (suite Jest completa), `npm run lint:state`, `npm run sw:precache -- --check`, `npm run build`, `node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD` y la batería Chromium de `.github/workflows/test.yml`.
