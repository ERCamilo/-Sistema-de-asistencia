# Diseño Técnico: Run 1 — `SafeHtml` Poka-Yoke y Limpieza de Superficie

## 1. Arquitectura de `SafeHtml` (Slice 1A)

### 1.1 Por qué `html\`...\`` en lugar de Sanitizer API o escapado manual
- **Modern Web Guidance (`sanitize-untrusted-html.md`)**: `Element.setHTML()` tiene soporte limitado (ausente en Safari), por lo que depender únicamente de la Sanitizer API rompería iOS/Safari o requeriría añadir `DOMPurify`.
- **Poka-Yoke (Toyota) / Secure by default**: con `html\`...\`` olvidar un escape en texto HTML o atributos entrecomillados se vuelve imposible por construcción; además `safeUrl()` protege sinks `href`/`src`/`action`.
- **Limitación conocida y frontera de confianza**: `html\`...\`` NO neutraliza interpolaciones dentro de manejadores `on*` inline (el parser HTML decodifica `&#39;`/`&quot;` antes de ejecutar JS), ni atributos sin comillas ni `<script>`/`<style>`. Por eso Slices 1B/1C eliminan toda interpolación dentro de `on*` y el verificador estático bloquea `on*=${...}`, unquoted `=${...}`, y `href/src=${sin safeUrl}`.

### 1.2 Grafo de dependencias acíclico y compatibilidad legacy
```
SafeHtml.js  <──  Sanitize.js (re-exporta html, unsafeHtml, safeUrl, isSafeHtml, safeJoin, toSafeHtmlString)
    ▲               ▲
    ├── DOMDiff.js  └── js/app.js (mantiene import explícito para preservar window.escapeHTML/escapeAttr/safeText)
    ├── RenderManager.js
    └── Modal.js
```
- `SafeHtml.js` contiene la implementación única de `escapeHTML` y `coerceRawToString` sin importar `Sanitize.js` (cero ciclos).
- `js/app.js` conserva `import './modules/utils/Sanitize.js'` para que `esbuild` mantenga los enlaces legacy `window.escapeHTML`, `window.escapeAttr` y `window.safeText` aunque todos los módulos nuevos importen `SafeHtml.js`.

### 1.3 Invariantes Poka-Yoke y NASA Power of 10
- **Marca infalsificable basada en `WeakMap`**: `SAFE_HTML_VALUES = new WeakMap()` guarda el string real. `isSafeHtml(v)` evalúa únicamente `typeof v === 'object' && v !== null && SAFE_HTML_VALUES.has(v)`. Ningún `Symbol` ni propiedad enumerable está expuesto en la instancia, y las instancias usan un prototipo nulo congelado (`SAFE_HTML_PROTO = Object.freeze(Object.create(null, { constructor: { value: undefined }, toString: { value() { return SAFE_HTML_VALUES.get(this) ?? ''; } } }))`), bloqueando falsificaciones vía `.constructor`, `JSON.parse` o `Object.getOwnPropertySymbols`.
- **Sin `valueOf()`**: solo se expone `toString()` (transicional para callers legacy que concatenan strings, con objetivo de retirarlo tras Run 1/Run 2) para evitar coerciones silenciosas en comparaciones (`==`).
- **Guardia estricta de plantilla**: `html(strings, ...values)` verifica `Array.isArray(strings) && Object.hasOwn(strings, 'raw') && Array.isArray(strings.raw) && Object.isFrozen(strings) && Object.isFrozen(strings.raw) && strings.length === strings.raw.length && strings.length === values.length + 1` y `typeof strings[i] === 'string'`.
- **Coerción segura de valores crudos**: `coerceRawToString` captura errores de `String(v)` (objetos `Object.create(null)`, `{"toString":"..."}`, `Symbol.toPrimitive` lanzador) y cae ordenadamente a `JSON.stringify(v)` → `Object.prototype.toString.call(v)` antes de `escapeHTML`.
- **Cotas NASA Power of 10**: `MAX_DEPTH = 16`, `MAX_ITEMS = 10000`, `length > MAX_ITEMS` verificado antes de iterar arreglos dispersos, aplanamiento iterativo con pila explícita y funciones `≤45` líneas.
- **Límite cross-realm**: al usar `WeakMap` privado de módulo, los valores `SafeHtml` son válidos únicamente dentro del mismo realm JS (documentado explícitamente; en `DOMDiff` / `Modal` / `RenderManager` un `SafeHtml` de otro realm no es tratado como `Node` y falla/ignora de forma segura).

### 1.4 Integración en Fronteras (`DOMDiff`, `RenderManager`, `Modal`)
- **`DOMDiff.apply` / `DOMDiff.patchSelf`**: si `typeof source === 'string' || isSafeHtml(source)`, usa `toSafeHtmlString(source).trim()`. Si no es string/SafeHtml, valida `isDomNode(source)` (`instanceof Node` incluyendo cross-realm vía `source.ownerDocument?.defaultView?.Node`); cualquier objeto plano falsificado o `null`/`undefined` es ignorado de forma segura sin alcanzar `this.patch()`.
- **`RenderManager.rootIdEquals(html, zoneId)`**: acepta `string` o `SafeHtml` (vía `toSafeHtmlString`). También se corrige `CSS.escape` en `restoreScrollPosition` (`L430`) si procede sin romper tests, o se registra en la deuda menor.
- **`Modal.prototype.render()` (`L55`) y `Modal.prototype.updateContent()` (`L240`)**: en Slice 1A aceptan `SafeHtml` para `content`/`newContent` y verifican nodos DOM reales. El blindaje de `title`, `subtitle`, `renderButtons()`, `confirm`, `alert`, `prompt` y la unificación del parser HTML (`<template>`/`DOMDiff` frente a `<noscript>` mXSS) se ejecutan en **Slice 1C (`REQ-R1C-05`)**.

## 2. Diseño del Motor Property-Based (`js/tests/helpers/PropertyTest.js`)

- **Cero dependencias npm** (`PBT-A` aprobado).
- **Determinismo**: PRNG `mulberry32(seed)` con semilla fija y reporte de `{ seed, iteration, counterexample }` ante fallo o excepción lanzada por la propiedad.
- **Shrinker acotado**: `MAX_SHRINK_STEPS = 200` (NASA Power of 10) para strings y arrays.
- **Oráculos en `jsdom`**: inserción real en `DOMDiff.apply` + `Modal.render()` inspeccionando `querySelectorAll`, atributos `/^on/i` y `href`/`src` peligrosos, round-trip de `textContent`/`getAttribute` y validación de composición sin doble escape.

## 3. Estrategia de Slice 1D (`MaintenanceUI` — Opción 1D-C)

1. Crear `CloudReconcileModal.js` extrayendo `handleCloudReconcile()` con `html\`...\`` y manejo completo de cancelación/Escape/errores sin `window.prompt`.
2. Conectar `DuplicatesScreenBoot.js` a `CloudReconcileModal.js`.
3. Migrar en **Verde** las 6 suites acopladas a `MaintenanceUI.js` (`WizardDeleteWiringTests`, `MaintenanceUICloudTests`, `ManualGroupExecutionTests`, `ManualWizardRenderTests`, `NameEscapingXssTests.js:21,44-117`, `AttendanceCleanupWiringTests.js`) hacia `DuplicatesScreen.js` y `CloudReconcileModal.js`.
4. Retirar `MaintenanceUI.js`, los imports duplicados de `js/app.js`, `window._maintenanceUI`, `VirtualScroll` duplicado, `ExtractedDashboard.js`, la asignación duplicada `js/app.js:1461`, y actualizar `EXCLUDED` en `scripts/build.cjs` (con ruta relativa al root) verificando limpieza en `sw-precache-manifest.js`.
