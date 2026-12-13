# Especificación SDD: Auditoría UI/UX — Run 1 (`#423` y `#425`)

Vocabulario normativo conforme a RFC 2119 (`MUST`, `SHALL`, `SHOULD`, `MAY`). Toda implementación y toda prueba DEBE referenciar explícitamente el identificador `REQ-*` correspondiente.

---

## Slice 1A — Núcleo `SafeHtml` (Poka-Yoke) e Interoperabilidad de Fronteras (`#423`)

### `REQ-R1A-01`: Escape automático por defecto y fronteras de contexto en `html`
La función etiquetada `html\`...\`` (`js/modules/utils/SafeHtml.js`) **SHALL** retornar un valor marcado e inmutable (`SafeHtml`) que escape automáticamente todas las interpolaciones no confiables (`&`, `<`, `>`, `"`, `'`) y normalice `\u0000` → `\uFFFD` en **nodos de texto HTML** y **atributos entrecomillados que no sean manejadores de eventos (`on*`) ni URLs (`href`, `src`, `action`, `formaction`) ni `<script>`/`<style>`**.

- **Precondición obligatoria de uso (Slices 1B–1D):** `escapeHTML` (`& < > " '`) NO neutraliza atributos sin comillas, manejadores `on*` inline (donde el parser HTML decodifica entidades antes de ejecutar JS) ni URLs `javascript:`/`data:`. Por tanto, todo template migrado **MUST NOT** interpolar valores en atributos sin comillas, `<script>`/`<style>` o atributos `on*`, y **MUST** envolver toda URL dinámica en `safeUrl()`.
- **Scenario: Escape de payload HTML/JS en texto y atributos entrecomillados**
  - **Given** una cadena no confiable `'<img src=x onerror=alert(1)>'` y un atributo `'a" onmouseover="alert(1)'`
  - **When** se construye ``html`<div title="${attr}">${text}</div>` `` y se inserta en el DOM mediante `DOMDiff.apply`
  - **Then** el árbol DOM renderizado **MUST NOT** contener elementos `<img>` ni atributos `onerror` o `onmouseover`, y el `textContent` / `getAttribute('title')` **MUST** conservar literalmente las cadenas originales.

### `REQ-R1A-02`: Marca Poka-Yoke infalsificable, guardia de plantilla congelada y coerción segura
La identidad de `SafeHtml` **MUST** residir exclusivamente en un `WeakMap` privado de módulo (`SAFE_HTML_VALUES`, nunca en `Symbol` enumerable ni en propiedades públicas como `__html` ni en `Symbol.for`). Las instancias **MUST** crearse con prototipo nulo congelado (`Object.create(SAFE_HTML_PROTO)` donde `SAFE_HTML_PROTO` es un objeto con prototipo `null`, `constructor: undefined` y congelado) y congelarse con `Object.freeze(instance)` para impedir falsificación vía `.constructor` o mutación de prototipo.
Invocar `html(...)` **MUST** validar que `Array.isArray(strings)`, `Object.hasOwn(strings, 'raw')`, `Array.isArray(strings.raw)`, `Object.isFrozen(strings)`, `Object.isFrozen(strings.raw)`, `strings.length === strings.raw.length`, `strings.length === values.length + 1` y que cada `strings[i]` sea `string`; cualquier incumplimiento **MUST** lanzar `TypeError`.

- **Scenario: Rechazo de falsificaciones (JSON, símbolos, `.constructor`, array mutable, llamada directa)**
  - **Given** objetos falsificados (`JSON.parse('{"__html":"<script>","toString":"..."}')`, `Object.create(null)`, `{ [Symbol.for('SafeHtml')]: true }`, `Object.getOwnPropertySymbols(html\`x\`)`, intento de `new (html\`x\`.constructor)('<script>')`, arreglo mutable `const f = ['<svg>']; f.raw = f`) o llamada directa `html('<script>')`
  - **When** se evalúa `isSafeHtml(...)`, se interpola dentro de ``html`${payload}` `` o se invoca `html(f)` / `html('<script>')`
  - **Then** `isSafeHtml` **MUST** retornar `false` para todo objeto no emitido por `SafeHtml.js`, `.constructor` **MUST** ser `undefined` (no constructible), `html(f)` y `html('<script>')` **MUST** lanzar `TypeError`, y cualquier objeto interpolado con `toString` no invocable o prototipo nulo **MUST** serializarse de forma segura sin lanzar (`JSON.stringify` o `Object.prototype.toString.call`) y quedar escapado.

### `REQ-R1A-03`: Composición segura sin doble escape y tabla explícita de valores
Al interpolar un `SafeHtml` o un arreglo que mezcle `SafeHtml` y valores crudos en `html\`...\``, cada `SafeHtml` **MUST** conservarse sin doble escape mientras los valores crudos **MUST** escaparse según esta tabla determinista:

| Tipo / Valor en `html\`${v}\`` | Resultado en HTML |
| :--- | :--- |
| `SafeHtml` | Contenido interno literal (sin re-escapar) |
| `null`, `undefined`, `false` | `''` (cadena vacía) |
| `true` | `'true'` |
| `0`, `-0` | `'0'` |
| `NaN`, `Infinity`, `-Infinity` | `'NaN'`, `'Infinity'`, `'-Infinity'` |
| `BigInt` | `String(v)` |
| `Symbol` | `escapeHTML(Symbol.prototype.toString.call(v))` |
| `Function` / Objeto normal / Objeto con `toString` roto o lanzador / `Object.create(null)` | `coerceRawToString(v)` pasado por `escapeHTML` (nunca lanza `TypeError`) |
| `Array` | Aplanado iterativo acotado (`REQ-R1A-05`) |

Adicionalmente, `escapeHTML(input)` exportado para compatibilidad legacy **MUST** mantener su semántica existente para `false` (`'false'`), `null`/`undefined` (`''`) y `0` (`'0'`), aplicando también `coerceRawToString` seguro para objetos con `toString` inválido o `Object.create(null)`.

- **Scenario: Composición de listas y bordes primitivos**
  - **Given** `[html\`<b>${'A & B'}</b>\`, '<script>x</script>', null, undefined, false, 0, -0, NaN, true, Symbol('s'), Object.create(null)]`
  - **When** se interpola en ``html`<ul>${items}</ul>` ``
  - **Then** el resultado **MUST** incluir `<b>A &amp; B</b>` (sin doble escape `&amp;amp;`), `&lt;script&gt;x&lt;/script&gt;`, `00NaNtrue`, `Symbol(s)`, `[object Object]`/`{}` escapado, y **MUST NOT** emitir `'null'`, `'undefined'` ni `'false'`.

### `REQ-R1A-04`: Opt-out explícito auditado (`unsafeHtml`)
La función `unsafeHtml(raw, reason)` **MUST** exigir `typeof raw === 'string'` y `typeof reason === 'string' && reason.trim().length > 0`, lanzando `TypeError` si falla cualquiera de las dos precondiciones, y retornar un `SafeHtml` congelado. Todo sitio que use `unsafeHtml` en producción **SHALL** quedar sujeto a revisión/allowlist estática en el verificador automático.

- **Scenario: Falla rápida sin justificación válida**
  - **Given** `unsafeHtml('<b>ok</b>')`, `unsafeHtml('<b>ok</b>', '   ')` o `unsafeHtml(123, 'número')`
  - **When** se invoca `unsafeHtml`
  - **Then** **MUST** lanzar `TypeError`.

### `REQ-R1A-05`: Cotas NASA Power of 10 en aplanamiento y `safeJoin`
La concatenación interna de arreglos en `html\`...\`` y `safeJoin(items, separator = '')` **MUST** aplicar cota explícita de profundidad (`MAX_DEPTH = 16`, iniciando en `depth = 0` en el argumento raíz; cada arreglo anidado incrementa `depth + 1`) y cota total de elementos visitados/hojas (`MAX_ITEMS = 10000`), mediante iteración acotada (sin recursión no acotada).
- Si `items` en `safeJoin` es `null`, `undefined` o `false`, **MUST** retornar un `SafeHtml` vacío. Si no es iterable/arreglo válido (y tampoco `null`/`undefined`/`false`), **MUST** lanzar `TypeError`.
- Para arreglos dispersos (`new Array(100000)`), la verificación anticipada `arr.length > MAX_ITEMS` **MUST** lanzar `RangeError` inmediatamente sin iterar millones de huecos.
- En `safeJoin(items, separator = '')`, `items` **MUST** aplanarse hasta `MAX_DEPTH`, omitiendo elementos `null`, `undefined` y `false` antes de unir; `separator` **MUST** escaparse si no es `SafeHtml`; y el resultado **MUST** ser un `SafeHtml` congelado. (En tablas grandes de >10,000 celdas, el llamador debe paginar/agrupar por filas).

- **Scenario: Protección DoS y filtrado limpio en `safeJoin`**
  - **Given** `safeJoin([html\`<b>A</b>\`, false, null, undefined, html\`<b>B</b>\`, '<x>'], ', ')`, un arreglo a profundidad `17`, y `new Array(100000)`
  - **When** se ejecuta `safeJoin`
  - **Then** el primer caso **MUST** producir `<b>A</b>, <b>B</b>, &lt;x&gt;` como `SafeHtml`, y los casos de profundidad `17` y arreglo disperso **MUST** lanzar `RangeError`.

### `REQ-R1A-06`: Interoperabilidad en fronteras DOM (`DOMDiff`, `RenderManager`, `Modal`, `Sanitize`)
- `DOMDiff.apply(target, source)` y `DOMDiff.patchSelf(target, source)` **MUST** aceptar `SafeHtml` junto con `string` legacy y nodos DOM reales (`isDomNode` validando `instanceof Node` incluyendo cross-realm vía `ownerDocument?.defaultView?.Node`). Si `source` no es `string`, `SafeHtml` ni un `Node` real, **MUST NOT** llamar a `this.patch()` ni copiar atributos desde objetos falsos (debe ignorar o lanzar de forma segura sin mutar el DOM).
- `RenderManager` (`rootIdEquals(html, zoneId)`) **MUST** aceptar `SafeHtml` además de `string` y usar `toSafeHtmlString` para detectar el `id` raíz sin anidar duplicados en `patchSelf`.
- `Modal.prototype.render()` (`Modal.js:20-65`) y `Modal.prototype.updateContent(newContent)` (`Modal.js:236-250`) **MUST** aceptar `SafeHtml` en `content` y `newContent` (además de `string` y `Node`), convirtiendo vía `toSafeHtmlString`. *(Nota: la blindaje completo de `Modal.js` para `title`, `subtitle`, `buttons`, `confirm`, `alert` y `prompt` forma parte del Slice 1C bajo `REQ-R1C-05`).*
- `toSafeHtmlString(value)` **MUST** retornar el string guardado si `isSafeHtml(value)`, retornar `value` si `typeof value === 'string'`, y lanzar `TypeError` para cualquier otro tipo. `SafeHtml` **MUST** exponer `toString()` (sin `valueOf()`) únicamente como puente transicional documentado para legacy.
- `js/modules/utils/Sanitize.js` **SHALL** importar de `SafeHtml.js` (grafo estrictamente acíclico `Sanitize.js → SafeHtml.js`) y re-exportar `html`, `unsafeHtml`, `safeUrl`, `isSafeHtml`, `safeJoin`, `toSafeHtmlString`, preservando `escapeHTML`, `escapeAttr`, `safeText` y `window.*`. `js/app.js` **MUST** mantener la importación de `Sanitize.js` hasta retirar todos los consumidores globales `window.*`.

### `REQ-R1A-07`: Property-Based Testing determinista (sin dependencias npm)
El helper `js/tests/helpers/PropertyTest.js` **MUST** implementar PRNG `mulberry32` con semilla fija, ejecución `forAll(gen, prop, { runs, seed })` que falle tanto ante `return false` como ante excepciones capturando el contraejemplo y la semilla, y un shrinker acotado (`MAX_SHRINK_STEPS = 200`, NASA P10). `js/tests/SafeHtml.test.js` **MUST** ejecutar al menos **2,000 casos generados en total** verificando en `jsdom` (mediante `DOMDiff.apply` sobre nodos reales):
1. Cero elementos `<script>`, `<img>`, `<svg>`, `<iframe>` ni atributos `on*` inyectados en contextos ``<div>${x}</div>`` y ``<div title="${x}" data-v="${x}">``.
2. Round-trip exacto (`el.textContent === raw.replace(/\u0000/g, '\uFFFD')` y `el.getAttribute('title') === raw.replace(/\u0000/g, '\uFFFD')`).
3. Composición multi-nivel sin doble escape.
4. Resistencia total ante objetos falsificados y URLs maliciosas vía `safeUrl`.

### `REQ-R1A-08`: Sanitizador de URLs (`safeUrl`)
La función `safeUrl(url)` en `SafeHtml.js` **MUST** eliminar caracteres de control ASCII (`\u0000-\u001F`, `\u007F`) y espacios externos, rechazar comillas/ángulos crudos (`"`, `'`, `<`, `>`), y permitir únicamente esquemas explícitos `http:`, `https:`, `mailto:`, `tel:` o rutas relativas seguras (`/`, `./`, `../`, `#` sin protocolo ni `//`, `\\` o `/\\` y bloqueando entidades HTML en el prefijo de esquema como `javascript&#58;` o `javascript&colon;`, así como `javascript:`, `vbscript:`, `data:`), devolviendo `''` para cualquier URL insegura o no-string.

- **Scenario: Bloqueo de `javascript:` ofuscado con espacios/control**
  - **Given** `' \u0001jAvAsCrIpT:alert(1)'`, `'data:text/html,<script>alert(1)</script>'` y `'https://ejemplo.com/a?b=1&c=2'`
  - **When** se pasa cada una a `safeUrl` y luego a ``html`<a href="${safeUrl(u)}">link</a>` ``
  - **Then** los dos primeros **MUST** producir `href=""` y el tercero **MUST** preservar `href="https://ejemplo.com/a?b=1&amp;c=2"`.

---

## Slice 1B — Cierre XSS en Vistas Principales (`#423`)

- `REQ-R1B-01`: `Header.js` **MUST** escapar `companyName` (`L127`), sanitizar `photoURL` mediante `safeUrl()` (`L77`, renderizando `<img>` únicamente cuando `safeUrl(photoURL)` sea no vacío y conservando el estático `onerror="this.remove()"` por contrato `AuthHeaderTests.js:94`), y proteger la búsqueda en `_HEADER_SUBTITLE` con `Object.hasOwn`.
- `REQ-R1B-02`: `AttendanceUI.js`, `ScrollService.js` y `AppState.js:385-396` **MUST** escapar `pos.name`, `emp.number`, `emp.id`, `pid`, `fingerprint` (`data-memo-f`), `stats`, `att.hoursWorked` y `ph.hours`; validar colores con `safePositionColor(pos.color, '#64748b')` en `style`; proteger `filterNames` con `Object.hasOwn`; forzar coerción `Number(a.hoursWorked) || 0` en `AppState.calculateStats`; escapar `emp.name` y restringir `scrollbarMode` (`always|on-scroll|hidden`) en `ScrollService.js`.
- `REQ-R1B-03`: `EmployeesUI.js` **MUST** eliminar interpolaciones `${...}` dentro de `ontoggle`/`onchange` en `renderEmployeeMultiFilter` mediante delegación (`toggle` en captura y `change`) con allowlist estricto, y retirar el bloque legacy inalcanzable `isEmployees ? ...` (`L635-718`) que contiene 7 interpolaciones sin escapar.
- `REQ-R1B-04`: `AnalyticsUI.js` **MUST** escapar `emp.number`, `emp.name` (texto + `title`), `pos.id`, `pos.name` y `cachedPayrollClosures` (`start`/`end`/`label`/`subtext`), forzar `Number(c.employeeCount) || 0`, validar colores con `safePositionColor(pos.color, '#64748b')` y reemplazar el despacho arbitrario `window[el.dataset.fn]` (`L41-43`) por una allowlist estricta de 8 entradas (`Object.hasOwn`) + `escapeAttr` en `data-fn`.
- `REQ-R1B-05`: `EmployeeProfileModal.js`, `ProfileTabs.js`, `LoansReadonlySection.js`, `ProfilePickers.js`, `EmployeeFloatingCard.js`, `EmployeeStatsService.js` y `CalendarView.js` **MUST** escapar todo texto y atributo no confiable (`emp.name`, `emp.id`, `emp.number`, `emp.phone`, `emp.email`, `emp.notes`, `pos.id`, `pos.name`, `paymentHistory[].period`, `loan.concept`/`startDate`/`status`); aplicar `safePositionColor(..., '#64748b')` en `ProfileTabs.js`; reemplazar `.replace(/"/g, '&quot;')` parcial en `EmployeeFloatingCard.js` por `escapeAttr`; forzar coerción numérica de horas y factores (`EmployeeStatsService.js:28`, `CalendarView.js:216,236`, `ProfileTabs.js:173,183,283`); reemplazar `window[dataset.cvNavAction]`/`window[dataset.cvSelectAction]` arbitrarios en `CalendarView.js` por allowlists estrictas e importar `escapeAttr` compartido desde `Sanitize.js`.
- `REQ-R1B-06`: El fallback de `window.onerror` en `index.html` **MUST** construir el banner `#critical-system-error` usando únicamente APIs DOM puras (`createElement`, `textContent`, `addEventListener`, `role="alert"`, `btn.type = 'button'`), **cero `innerHTML`**, **cero `onclick` inline** y **cero imports de módulos externos** para resistir fallos de red o carga.

## Slice 1C — Cierre XSS en `Modal.js`, Modales y Clima (`#423`) — Alcance Planificado

- `REQ-R1C-01`: `EmployeeModal.js`, `LeaderModal.js`, `PositionModal.js` y `AdvancedAttendanceModal.js` **MUST** escapar todos los nombres, emails, notas y valores duplicados interpolados en HTML/atributos, sin interpolar en `on*`.
- `REQ-R1C-02`: `SnapshotDiffModal.js`, `IncomingChangeModal.js`, `OutgoingConflictModal.js` y `DataOpsModals.js` **MUST** escapar todas las descripciones, nombres y detalles provenientes de backups o payloads remotos.
- `REQ-R1C-03`: `WeatherPanel.js` **MUST** escapar `loc.name` y cadenas provenientes de respuestas externas de WeatherAPI (y eliminar `onclick` interpolado).
- `REQ-R1C-04`: Suite de regresión XSS debe validar todos los módulos de 1B y 1C con payloads reales en `jsdom`.
- `REQ-R1C-05`: `Modal.js` **MUST** soportar `SafeHtml` y escapar `string` planos en `title`, `subtitle`, `renderButtons()` (`btn.text`, validando `btn.class`/`btn.style` y `position`/`sizeClasses` con `Object.hasOwn`), `Modal.confirm`, `Modal.alert` y `Modal.prompt` (eliminando su `escapeAttr` local incompleto en `L328` y usando contador único en lugar de `Date.now()`).

## Slice 1D — Limpieza de Código Muerto y Exclusiones de `dist/` (`#425`) — Alcance Planificado

- `REQ-R1D-01`: Extraer `handleCloudReconcile()` desde `MaintenanceUI.js` hacia `CloudReconcileModal.js` (incluyendo manejo explícito de cancelación, Escape, errores de red/snapshot sin `window.prompt`), conectado desde `DuplicatesScreenBoot.js`.
- `REQ-R1D-02`: Enumerar y migrar en Verde los 6 tests de contrato acoplados a `MaintenanceUI.js` (`WizardDeleteWiringTests`, `MaintenanceUICloudTests`, `ManualGroupExecutionTests`, `ManualWizardRenderTests`, `NameEscapingXssTests.js:21,44-117`, `AttendanceCleanupWiringTests.js`) hacia `DuplicatesScreen.js` / `CloudReconcileModal.js` antes de retirar `MaintenanceUI.js`, sus dos imports en `js/app.js` (`L250`, `L407`), `window._maintenanceUI` y el `window.prompt` nativo (`L786`).
- `REQ-R1D-03`: Eliminar las dos copias sin instanciar de `VirtualScroll` (`js/modules/components/VirtualScroll.js`, `js/modules/ui/VirtualScroll.js`) y su import en `js/app.js:248`.
- `REQ-R1D-04`: Eliminar `ExtractedDashboard.js` y la asignación duplicada `window.deletePosition = EmployeesUI.deletePosition;` en `js/app.js:1461`.
- `REQ-R1D-05`: Excluir `Onboarding-funcional.html`, `_mobile_preview.html`, `pruebas`, `screenshots`, `design.md`, `ROADMAP_BASE_SA_MINI_INTEGRACION.md` y `README.md` mediante coincidencia por ruta relativa al root en `scripts/build.cjs`, verificando `BuildScript.test.js` y `ServiceWorkerPrecacheManifest.test.js` (cero referencias a archivos eliminados/excluidos).
