# Run 1 — Bitácora: Seguridad XSS (`#423`) y Limpieza de Código Muerto (`#425`)

> **Estado actual:** ✅ **Run 1 completado y publicado en `feat/auditoria-ui-run-01`** (`v1.7.170`, `JUDGMENT: APPROVED` en 1A, 1B y Día del Juicio consolidado `1C + 1D`, `770/770` suites / `8,008` tests PASS, correcciones `P0+2×P1` verificadas en Chromium real). Reglas piloto + modelo Coordinador-Verificador en `LIBRO-DE-DESARROLLO.md`.

| Campo | Valor |
|---|---|
| Unidad | Run 1 — Slices `1A`, `1B`, `1C`, `1D` |
| Rama | `feat/auditoria-ui-run-01` (base `pre-produccion`) |
| Spec SDD | `openspec/changes/auditoria-ui-run-01/` |
| Issues | `#423`, `#425` (índice `#439`) |
| Baseline inicial | 4 suites focales (`DOMDiffTests`, `NameEscapingXssTests`, `RenderBatchingTests`, `BuildScript`: 25/25 PASS) + `lint:state` (332 escrituras directas, baseline 336, 0 deuda nueva) |

---

## Slice 1A — Núcleo `SafeHtml` (Poka-Yoke) e Interoperabilidad de Fronteras

### 1. Revisión EGM (Goldfish) sobre Spec SDD
Se despacharon **3 subagentes Goldfish paralelos** sin historial previo sobre `openspec/changes/auditoria-ui-run-01/`:
- **Goldfish 1 (Claridad y Supuestos):** 2 Blockers, 6 Majors, 1 Nit — detectó inconsistencia `Symbol` vs `WeakMap`, crash de `String()` ante `{"toString":"..."}` / `Object.create(null)`, brecha `on*` / `href` en `1B/1C`, tabla completa de primitivos, ambigüedades de `safeJoin`/`MAX_DEPTH`, crash-isolation de `index.html`, migración de las 6 suites de `MaintenanceUI.js` y cota de shrinking en PBT.
- **Goldfish 2 (Ajuste al Código):** 3 Blockers, 3 Majors, 2 Nits — detectó que `Modal.js` expone `render()` (no `createElement()`), el orden de actualización de `NameEscapingXssTests.js` en `1D`, la necesidad de retener `import './modules/utils/Sanitize.js'` en `js/app.js` para no perder `window.escapeHTML` en `esbuild`, y la inclusión explícita de `Modal.js` en `Slice 1C`.
- **Goldfish 3 (Seguridad CF):** 2 Blockers, 6 Majors, 1 Nit — confirmó el vector `html\`\`.constructor(...)` / `SafeHtml.prototype`, bypass de `strings.raw` mutable o `Object.prototype.raw`, falta de `safeUrl()`, falta de validación `instanceof Node` en `DOMDiff.apply`/`patchSelf`, diferencial mXSS `<noscript>` entre `<template>` y `<div>`, y eliminación de `valueOf()`.

**Resolución:** Todos los **Blockers** y **Majors** quedaron integrados en `proposal.md`, `specs/run-01-spec.md`, `design.md` y `tasks.md` (`REQ-R1A-01`..`REQ-R1A-08`, `REQ-R1C-05`, `REQ-R1D-01`..`05`) antes de escribir el primer test en rojo.

### 2. Matriz de Trazabilidad Bidireccional (Slice 1A)

| Requisito SDD | Implementación en Producción | Verificación (Unit / PBT / Regresión) | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R1A-01` Escape por defecto y fronteras de contexto | `js/modules/utils/SafeHtml.js` | `js/tests/SafeHtml.test.js` | ✅ |
| `REQ-R1A-02` Marca Poka-Yoke `WeakMap`, `SAFE_HTML_PROTO` nulo y coerción segura | `js/modules/utils/SafeHtml.js` | `js/tests/SafeHtml.test.js` | ✅ |
| `REQ-R1A-03` Composición sin doble escape y tabla de valores | `js/modules/utils/SafeHtml.js` | `js/tests/SafeHtml.test.js` | ✅ |
| `REQ-R1A-04` Opt-out auditado `unsafeHtml` | `js/modules/utils/SafeHtml.js` | `js/tests/SafeHtml.test.js` | ✅ |
| `REQ-R1A-05` Cotas NASA P10 (`MAX_DEPTH`/`MAX_ITEMS`) y `safeJoin` | `js/modules/utils/SafeHtml.js` | `js/tests/SafeHtml.test.js` | ✅ |
| `REQ-R1A-06` Fronteras `DOMDiff` (real `Node`), `RenderManager`, `Modal.render`, `Sanitize` | `Sanitize.js`, `DOMDiff.js`, `RenderManager.js`, `Modal.js` | `js/tests/SafeHtml.test.js`, `DOMDiffTests.test.js`, `RenderBatchingTests.test.js` | ✅ |
| `REQ-R1A-07` Property-Based Testing determinista (≥2,000 casos, `MAX_SHRINK_STEPS`) | `js/tests/helpers/PropertyTest.js` | `js/tests/SafeHtml.test.js` (3,000 casos en `jsdom`) | ✅ |
| `REQ-R1A-08` Sanitizador de URLs `safeUrl` | `js/modules/utils/SafeHtml.js` | `js/tests/SafeHtml.test.js` | ✅ |

### 3. Cambios por Archivo (Slice 1A)

| Archivo | Estado | Rol y Contrato Trazable (`REQ-*`) |
| :--- | :---: | :--- |
| `js/modules/utils/SafeHtml.js` | Nuevo (227 líneas) | `html`, `safeJoin`, `unsafeHtml`, `safeUrl`, `isSafeHtml`, `toHtmlString`; marca privada `WeakMap` + `SAFE_HTML_PROTO` nulo congelado (sin `constructor` ni `valueOf`); validación `Object.getOwnPropertyDescriptor` anti-TOCTOU y arreglos dispersos; coerción defensiva (`coerceRawToString`/`safeObjectFallback`) ante `[Symbol.toStringTag]` y `Proxy` revocado; normalización `\u0000 → \uFFFD`; cotas NASA P10 (`MAX_DEPTH = 16`, `MAX_ITEMS = 10000`) (`REQ-R1A-01..05, 08`). |
| `js/modules/utils/Sanitize.js` | Modificado | Import acíclico desde `SafeHtml.js`; re-exporta la API `SafeHtml` manteniendo `escapeHTML`, `escapeAttr`, `safeText` y los enlaces globales `window.*` (`REQ-R1A-06`). |
| `js/modules/utils/DOMDiff.js` | Modificado | Exporta `isDomNode(node, { allowComment = false })` con brand check WebIDL (`Node.prototype.hasChildNodes.call(node)` + `nodeType` `1/3/11` y `8` opcional); endurece `apply`/`patchSelf` para `SafeHtml` y rechazo de `FakeNode`/`ownerDocument` falsificado; protege `patch` ante `oldNode.parentNode` desconectado (`REQ-R1A-06`). |
| `js/modules/core/RenderManager.js` | Modificado | `rootIdEquals` soporta `SafeHtml`; `restoreScrollPosition` busca por coincidencia directa `n.dataset?.preserveScroll === id` (sin selector CSS interpolado y compactado a `≤60` líneas) (`REQ-R1A-06`). |
| `js/modules/components/Modal.js` | Modificado | Importa `isDomNode` desde `../utils/DOMDiff.js`; `render()` y `updateContent()` aceptan `SafeHtml` y nodos DOM reales (`REQ-R1A-06`). |
| `sw-precache-manifest.js` | Actualizado (`npm run sw:precache`) | Agrega `./js/modules/utils/SafeHtml.js` (545 activos precacheados). |
| `js/tests/helpers/PropertyTest.js` | Nuevo (125 líneas) | Motor PBT determinista (`mulberry32`, `MAX_SHRINK_STEPS = 200`, `forAll`, `arbXssString`, `arbForgedObject`, `arbArray`, `arbString`), 0 dependencias npm (`REQ-R1A-07`). |
| `js/tests/SafeHtml.test.js` | Nuevo (415 líneas) | 8 pruebas cubriendo `REQ-R1A-01..08`, nodos cross-realm `iframe`, rechazo de `FakeNode`, TOCTOU getter, `Proxy` revocado, `[Symbol.toStringTag]` con excepción y **3,000 casos PBT deterministas** en `jsdom` (semillas `101`, `202`, `303`, `404`, `505`). |
| `scratch/verify_slice1a.mjs`, `scratch/test_verify_slice1a.mjs` | Fuera del repo | Herramientas Script-First TDD para trazabilidad bidireccional, NASA P10, escaneo de sinks y presupuesto de líneas (verificadas `Rojo → Verde`). |

### 4. Día del Juicio (`judgment-day`)
- **Ronda 1** (2 jueces ciegos paralelos con lente CF Security sobre el diff inmutable): 2 hallazgos **SEVERE** corroborados (`CF-01`: `ownerDocument.defaultView.Node` falsificable en `DOMDiff`/`Modal`; `CF-02`: excepción no controlada ante `[Symbol.toStringTag]` malicioso o `Proxy` revocado en coerción) más warnings (getter TOCTOU en `strings`, arreglo disperso `Object.prototype[0]`, comillas crudas en `safeUrl`, saltos de línea en `data-preserve-scroll`, `patchSelf` en nodo desconectado). Se escribieron primero pruebas en **ROJO** en `js/tests/SafeHtml.test.js` para todos los hallazgos y se resolvieron en **VERDE**.
- **Ronda 2** (re-juicio acotado sobre el diff actualizado): Juez A `PASS (0 severe, 0 warnings)`, Juez B `PASS (0 severe, 1 nit [N2]: RenderManager.restoreScrollPosition con 61 líneas)`. Veredicto oficial: **`JUDGMENT: APPROVED`**. El nit `[N2]` se aplicó de inmediato reduciendo `restoreScrollPosition` a `≤60` líneas y re-verificando todos los gates.

### 5. Evidencia de Gates
- `verify_slice1a.mjs` (trazabilidad bidireccional, NASA P10, escaneo de sinks, presupuesto): `ok: true`, `reqCount: 8`, `errors: []`, `changedProdLines: 337` (`≤400` según regla `7-C`).
- `npm test -- --silent`: **767/767 suites PASS**, **8,020/8,020 tests PASS** (incluye 3,000 iteraciones PBT en `SafeHtml.test.js`).
- `npm run lint:state`: PASS — 332 escrituras directas en 23 archivos (baseline 336, 0 deuda nueva).
- `node scripts/build.cjs`: PASS — 517 módulos → `js/app.js` (3,526 KB), 29 activos precacheados en `dist/`.
- `node scripts/release-manifest.cjs --check`: PASS (exit 0). Nota: `.githooks/pre-commit` y `npm run test:release` (`--release`) requieren subir `APP_VERSION` (`> 1.7.168`) + `CHANGELOG` en `js/modules/config/AppVersion.js` y regenerar `app-release.json` (`npm run build`) al hacer commit de JS runtime; diferido hasta autorización explícita del usuario (`ask-always`).

### 6. Rollback
Revertir los archivos de Slice 1A (`SafeHtml.js`, cambios mínimos en `Sanitize.js`, `DOMDiff.js`, `RenderManager.js`, `Modal.js`, `SafeHtml.test.js`, `PropertyTest.js`) deja todos los consumidores existentes operando con `escapeHTML`/`escapeAttr` sin pérdida de compatibilidad ni cambios de datos.

---

## Slice 1B — Cierre XSS en Vistas Principales, Helpers Directos y Fallback `index.html` (`#423`)

### 1. Auditoría CF Security (Fases 1–4) y Script-First TDD
- **Fases 2–3 (Caza + Verificación Independiente):** Se ejecutaron 2 cazadores paralelos sobre las vistas principales y perfiles/reportes más un verificador independiente con prueba de concepto ejecutable:
  - Confirmados y corregidos: vectores `V-01..V-14` y `AP-01..AP-14`, `AP-16..AP-22`, `AP-24..AP-28` junto con 4 helpers directos (`ScrollService.js`, `LoansReadonlySection.js`, `ProfilePickers.js`, `CalendarView.js`).
  - Falsos positivos confirmados: `V-15`/`V-16` (llamadores privados con literales en `EmployeesUI.js`, igualmente migrados a delegación `data-*` por cumplimiento estricto de `REQ-R1B-03`), `V-17` (bloque legado `isEmployees` inalcanzable, eliminado en `EmployeesUI.js`), `AP-15` y `AP-23`.
- **Script-First TDD:** `scratch/verify_slice1b.mjs` validado `Rojo → Verde` (`scratch/test_verify_slice1b.mjs`) comprueba trazabilidad bidireccional `REQ-R1B-01..06`, cotas NASA P10 (`≤60` líneas en helpers nuevos incluyendo `toFiniteNumber`), ausencia de handlers `on*=${...}`, atributos sin comillas y presupuesto de líneas (`≤400`).

### 2. Matriz de Trazabilidad Bidireccional (Slice 1B)

| Requisito SDD | Implementación en Producción | Verificación (`Slice1BXssRegression.test.js` + Contratos) | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R1B-01` Blindaje de `Header.js` (`companyName`, `activeProjectName`, `providerData`/`photoURL` vía `safeUrl`, `displayName`, `Object.hasOwn`) | `js/modules/ui/Header.js` | `REQ-R1B-01` + `AuthHeaderTests.js` | ✅ |
| `REQ-R1B-02` Escape en `AttendanceUI.js` + `ScrollService.js` + coerción `toFiniteNumber` (`WeekViewTotalsRow`, filas, filtros, `statCard*`, `Object.hasOwn`) | `js/modules/ui/AttendanceUI.js`, `js/modules/services/ScrollService.js`, `js/modules/core/AppState.js` | `REQ-R1B-02` + `AttendanceUITests.js` + `ScreenScroll.test.js` | ✅ |
| `REQ-R1B-03` Migración sin `on*` inline en `EmployeesUI.js` (`toggle`/`change` delegados con `Object.hasOwn`, retiro de bloque `isEmployees` muerto) | `js/modules/features/employees/EmployeesUI.js` | `REQ-R1B-03` | ✅ |
| `REQ-R1B-04` Blindaje de `AnalyticsUI.js` (tablas/cierres/date-picker escapados, `_DATE_PICKER_FN_MAP` con allowlist + `Object.hasOwn`, `toFiniteNumber` y sort numérico seguro) | `js/modules/features/analytics/AnalyticsUI.js` | `REQ-R1B-04` + `ReportsScopedToActiveObra.test.js` | ✅ |
| `REQ-R1B-05` Blindaje de Perfil, Estadísticas, `FloatingCard`, `CalendarView` y `AppState` (`calculateStats`, `getEmployeeMTDStats`, `getHoursWorked`, `toFiniteNumber`) | `EmployeeProfileModal.js`, `ProfileTabs.js`, `LoansReadonlySection.js`, `ProfilePickers.js`, `EmployeeStatsService.js`, `EmployeeFloatingCard.js`, `CalendarView.js`, `AppState.js` | `REQ-R1B-05` + `EmployeeAvatarTests.test.js` + `PositionVisualsTests.test.js` + `InvalidateAllStatsTests.test.js` | ✅ |
| `REQ-R1B-06` Fallback `window.onerror` en `index.html` con DOM puro (`createElement`/`textContent`/`addEventListener`, `type="button"`, `role="alert"`, anti-duplicado, cero `innerHTML`/`onclick`/imports) | `index.html` | `REQ-R1B-06` | ✅ |

### 3. Cambios por Archivo (Slice 1B)

| Archivo | Rol y Contrato Trazable (`REQ-*`) |
| :--- | :--- |
| `js/modules/core/AppState.js` | Exporta `toFiniteNumber(value, fallback = 0, positiveOnly = false)` (rechaza `''`/espacios/`null`/`undefined`/`boolean`/`NaN`/`Infinity`); endurece `calculateStats`, `getEmployeeMTDStats` y `getHoursWorked` (`REQ-R1B-02`, `REQ-R1B-05`). |
| `js/modules/ui/Header.js` | Escapa `companyName`/`activeProjectName`, filtra `photoURL` con `safeUrl` manteniendo contrato `onerror="this.remove()"`, valida `Object.hasOwn` en mapas de despacho y coerciona `displayName` (`REQ-R1B-01`). |
| `js/modules/ui/AttendanceUI.js` | Escape/coerción en `WeekViewTotalsRow`, `getCheckColor`, `statCard`/`statCard_clock`, `EmployeeRow`, `EmployeeRowCompact`, `_buildWeekRow` (con `type="button"`), filtros por día/semana (`String(emp.number ?? '')`), `Object.hasOwn(_ACTION_MAP, action)` y limpieza de clave/import duplicado (`REQ-R1B-02`). |
| `js/modules/services/ScrollService.js` | Allowlist `resolveScrollbarMode`, escape de `emp.name` y `toFiniteNumber` en horas regulares y trabajadas (`REQ-R1B-02`). |
| `js/modules/features/employees/EmployeesUI.js` | Delegación `toggle` (captura) y `change` con `Object.hasOwn` en filtros múltiples sin `ontoggle`/`onchange` interpolados; elimina bloque muerto `isEmployees` (`REQ-R1B-03`). |
| `js/modules/features/analytics/AnalyticsUI.js` | Allowlist `_DATE_PICKER_FN_MAP`, `Object.hasOwn` en tablas/clicks/changes/date-picker, escape de tablas/cierres/pickers, `toFiniteNumber` en gráficas/Excel/`dayLimit`/cierres y sort numérico con `String(a.number ?? '')` (`REQ-R1B-04`). |
| `js/modules/features/profile/EmployeeProfileModal.js` | Sanitización de atributos y título de encabezado en modal de perfil (`REQ-R1B-05`). |
| `js/modules/features/profile/ProfileTabs.js` | Escape de textos/atributos, `safePositionColor`, y `toFiniteNumber(..., ..., true)` en factores y `regularHoursPerDay` de `ProfileTabNomina` y `ProfileTabResumen` (`REQ-R1B-05`). |
| `js/modules/features/profile/LoansReadonlySection.js` | Escape de campos/atributos, `Object.hasOwn` en estados y guardias `loan?.` (`REQ-R1B-05`). |
| `js/modules/features/profile/ProfilePickers.js` | Escape de `emp.id` en `data-arg` y validación de fecha en `ProfileHireDatePicker` (`REQ-R1B-05`). |
| `js/modules/features/stats/EmployeeStatsService.js` | Coerción `toFiniteNumber(att.hoursWorked)` en totales (`REQ-R1B-05`). |
| `js/modules/ui/components/EmployeeFloatingCard.js` | Escape de `id`, `notes`, `name`, `pid` y nombres de posición; `Object.hasOwn(_FC_ACTION_MAP, action)` y `toFiniteNumber` en métricas mini (`REQ-R1B-05`). |
| `js/modules/ui/components/CalendarView.js` | Usa `Sanitize.escapeAttr`, allowlists estrictas `_CV_NAV_ACTIONS`/`_CV_SELECT_ACTIONS`, `safeColor(pos.color)` y `toFiniteNumber` en `_positionWorkSegments`, `expectedHours` y `workedHours` (`REQ-R1B-05`). |
| `index.html` | Reescritura completa del fallback `window.onerror` (`#critical-system-error`) con DOM puro (`createElement`, `textContent`, `addEventListener`), prevención de banners duplicados y cero `innerHTML`/`onclick`/imports (`REQ-R1B-06`). |
| `js/tests/Slice1BXssRegression.test.js` | Suite de regresión TDD con 6 pruebas (`REQ-R1B-01..06`) cubriendo XSS, `Object.prototype`, `Infinity`, `''`/`null`, `WeekViewTotalsRow`, `MTD`/`Hours`, `FloatingCard`, `CalendarView` e `index.html` (`6/6 PASS`). |
| `scratch/verify_slice1b.mjs`, `scratch/test_verify_slice1b.mjs` | Verificador Script-First TDD fuera del repo (validado `Rojo → Verde`). |

### 4. Día del Juicio (`judgment-day`)
- **Ronda 1** (2 jueces ciegos paralelos sobre `scratch/slice-1b.diff`, 1,758 líneas): hallazgos **SEVERE** corroborados (`WeekViewTotalsRow` sin coerción en `AttendanceUI.js`, `AppState.getEmployeeMTDStats`/`getHoursWorked`/`getEmployeeTotalHours` sin coerción de horas, y `ProfileTabNomina` con factores vacíos/nulos -> `0x` y `regularHoursPerDay` -> `$NaN/día`), además de warnings compartidos (`Infinity`, `CalendarView._positionWorkSegments`, `AnalyticsUI` gráficas/Excel/sort numérico, `Object.hasOwn`, `ScrollService`, `LoansReadonlySection`, `ProfilePickers`, `Header` `displayName`). Todos recibieron tests en **ROJO** (4 failed, 2 passed en `Slice1BXssRegression.test.js`) antes de corregir y validar en **VERDE** (`6/6` en `Slice1BXssRegression.test.js` y `367/367` suites / `3,701/3,701` tests en `--findRelatedTests`).
- **Ronda 2** (re-juicio ciego acotado sobre `scratch/slice-1b-r2.diff`, 2,183 líneas): **Juez A** `PASS (SEVERE: 0, WARNING: 0, NIT: 1)` y **Juez B** `PASS (SEVERE: 0, WARNING: 0, NIT: 2)` (nits menores no bloqueantes diferidos por alcance/Slice 1D). Veredicto oficial: **`JUDGMENT: APPROVED`**.

### 5. Evidencia de Gates (Slice 1B)
- `verify_slice1a.mjs`: `ok: true`, `reqCount: 8`, `errors: []`, `changedProdLines: 337`.
- `verify_slice1b.mjs`: `ok: true`, `reqCount: 6`, `errors: []`, `changedSlice1BProdLines: 341` (`≤400`), `addedJsLines: 312`, `deletedSlice1BProdLines: 323`.
- `npm test -- --silent`: **768/768 suites PASS**, **8,026/8,026 tests PASS** (0 fallos, 0 omitidos; 206.106 s).
- `npm run lint:state`: PASS — 332 escrituras directas en 23 archivos (baseline 336, 0 deuda nueva).
- `node scripts/build.cjs`: PASS — 517 módulos → `js/app.js` (3,523 KB), 29 activos precacheados en `dist/`.
- `node scripts/release-manifest.cjs --check`: PASS (exit 0); commit/push/`--release` diferidos hasta aprobación explícita (`ask-always`).

### 6. Rollback
Revertir los 14 archivos de producción listados en Slice 1B (junto con `js/tests/Slice1BXssRegression.test.js`) deja intacto Slice 1A (`SafeHtml` + fronteras `DOMDiff`/`RenderManager`/`Modal`) sin alterar estructuras persistidas en IndexedDB/Firestore.

---

## Slice 1C — Cierre XSS en `Modal.js`, Modales Operativos/Conflicto y `WeatherPanel.js` (`#423`, Piloto)

### 1. Métricas del Piloto y Caza Script-First
- **Telemetría del sub-run:** **0 subagentes lanzados** (caza XSS completa y auditoría de llamadores `Modal`/`window.showConfirm` ejecutadas de forma determinista con scripts en `scratch/` y herramientas locales; ahorro significativo respecto a los 3 cazadores + 2 jueces usados en Slice 1B).
- **Día del Juicio:** Diferido al cierre del Run 1 (después de **Sub-run 1D**) y sujeto a aprobación explícita del usuario.
- **Script-First TDD:** `scratch/verify_slice1c.mjs` validado `Rojo → Verde` (`scratch/test_verify_slice1c.mjs`) verifica trazabilidad `REQ-R1C-01..05`, cero handlers `on*=` inline en los 10 archivos objetivo, cotas NASA Power of 10 (`≤60` líneas en helpers nuevos) y presupuesto (`≤400` líneas añadidas).

### 2. Matriz de Trazabilidad Bidireccional (Slice 1C)

| Requisito SDD | Implementación en Producción | Verificación (`Slice1CXssRegression.test.js` + Contratos) | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R1C-01` Modales CRUD y Asistencia Avanzada escapados y sin `onchange` inline | `EmployeeModal.js`, `LeaderModal.js`, `PositionModal.js`, `AdvancedAttendanceModal.js` | `REQ-R1C-01` + `AdvancedAttendanceCoherenceTests.test.js` + `PositionSalaryModalTests.test.js` | ✅ |
| `REQ-R1C-02` Modales de sincronización, conflictos y respaldo (`SnapshotDiffModal`, `IncomingChangeModal`, `OutgoingConflictModal`, `DataOpsModals`) | `SnapshotDiffModal.js`, `IncomingChangeModal.js`, `OutgoingConflictModal.js`, `DataOpsModals.js` | `REQ-R1C-02` + `SnapshotDiffModalTests.test.js` + `IncomingChangeModalTests.test.js` + `OutgoingConflictModalTests.test.js` + `DataOpsModalsTests.test.js` | ✅ |
| `REQ-R1C-03` Blindaje de `WeatherPanel.js` (`WeatherAPI`, ubicación, métricas, colores y retiro de `onclick` inline via `data-app-stop-only="1"`) | `js/modules/features/weather/WeatherPanel.js` | `REQ-R1C-03` + `WeatherUITests.js` + `WeatherPanelToggleTests.test.js` | ✅ |
| `REQ-R1C-04` Regresión `SafeHtml` / sin doble escape en llamadores de `Modal` y `window.showConfirm` | `LeadersList.js`, `EmployeesList.js`, `PositionsList.js`, `PayRateChangeNotice.js`, `PettyCashUI.js`, `PayrollUI.js`, `LoansController.js`, `LoanAccountController.js`, `LoanDuplicateReview.js`, `PersonnelIconPickerModal.js`, `js/app.js` | `REQ-R1C-04` + `PayRateChangeNotice.test.js` + `NameEscapingXssTests.test.js` + `LoanDuplicateResolveHandlersTests.test.js` | ✅ |
| `REQ-R1C-05` Endurecimiento de núcleo `Modal.js` (`_txt`, `_btnCls`, `_btnSty`, `_SIZES`/`_POS`/`_TYPES` con `Object.hasOwn`, `_seq`, `type="button"`, `confirm`/`alert`/`prompt`, retiro de `escapeAttr` local) | `js/modules/components/Modal.js` | `REQ-R1C-05` + `ModalTests.js` + `verify_slice1a.mjs` (`changedProdLines: 389 ≤ 400`) | ✅ |

### 3. Evidencia de Gates (Slice 1C)
- `Slice1CXssRegression.test.js`: **5/5 tests PASS** (cierre XSS, `<noscript>` mXSS, `SafeHtml`, prototipos `toString`/`constructor`, atributos `'`/`"`, `type="button"`, IDs únicos y delegación).
- `npx jest --silent --findRelatedTests ...` (todos los archivos modificados de Slice 1C + suites núcleo): **188/188 suites PASS**, **1,919/1,919 tests PASS** (0 fallos, 0 omitidos).
- `verify_slice1a.mjs`: `ok: true`, `reqCount: 8`, `errors: []`, `changedProdLines: 389` (`≤400`).
- `verify_slice1b.mjs`: `ok: true`, `reqCount: 6`, `errors: []`, `changedSlice1BProdLines: 341` (`≤400`).
- `verify_slice1c.mjs`: `ok: true`, `reqCount: 5`, `errors: []`, `changedSlice1CTargetAddedLines: 209`, `changedSlice1CProdLines: 278` (`≤400`).
- `npm run lint:state`: PASS — **332** escrituras directas en 23 archivos (baseline 336, 0 deuda nueva).
- `node scripts/build.cjs`: PASS — **517** módulos → `js/app.js` (3,526 KB), **29** activos precacheados.
- `node scripts/release-manifest.cjs --check`: PASS (código 0); Día del Juicio y commit/push diferidos según reglas piloto y `ask-always`.

---

## Slice 1D — Retiro de Código Muerto y Exclusiones de `dist/` (`#425`, Piloto)

### 1. Métricas del Piloto (`1C + 1D` vs `SDD + 1A + 1B`)
- **Telemetría acumulada del piloto (`1C + 1D`):** **0 subagentes lanzados** (vs **10 subagentes** usados en `SDD + 1A + 1B`: 3 EGM Goldfish + 2 Día del Juicio 1A + 3 Cazadores/Verificador CF Security 1B + 2 Día del Juicio 1B).
- **Script-First TDD:** `scratch/verify_slice1d.mjs` validado `Rojo → Verde` (`scratch/test_verify_slice1d.mjs`) verifica trazabilidad `REQ-R1D-01..05`, ausencia real de los 4 archivos legacy, cero referencias muertas en `js/app.js`/`DuplicatesScreenBoot.js`/`sw.js`/`sw-precache-manifest.js`, cero `window.prompt`, cotas NASA Power of 10 (`≤60` líneas por función en `CloudReconcileModal.js`) y presupuesto (`121 ≤ 400` líneas añadidas).

### 2. Matriz de Trazabilidad Bidireccional (Slice 1D)

| Requisito SDD | Implementación / Retiro | Verificación | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R1D-01` Extracción de reconciliación nube ↔ local con `SafeHtml`, manejo de cancelación/`Escape`/red/snapshot y cero `window.prompt` | `js/modules/ui/CloudReconcileModal.js` (114 líneas, funciones ≤45 líneas) + cableado en `js/modules/ui/DuplicatesScreenBoot.js` | `CloudReconcileModal.test.js` (`REQ-R1D-01`) | ✅ |
| `REQ-R1D-02` Migración en Verde de las 6 suites acopladas a `MaintenanceUI.js` y retiro del módulo, sus imports en `js/app.js` y `window._maintenanceUI` | Migradas `NameEscapingXssTests.js`, `AttendanceCleanupWiringTests.js`, `WizardDeleteWiringTests.js`, `MaintenanceUICloudTests.js`, `ManualGroupExecutionTests.js`, `ManualWizardRenderTests.js`; eliminado `MaintenanceUI.js`; limpiados `js/app.js`, `sw.js` y `sw-precache-manifest.js` (`npm run sw:precache`, 542 activos) | 6 suites migradas (30/30 tests PASS) + `CloudReconcileModal.test.js` (`REQ-R1D-02`) | ✅ |
| `REQ-R1D-03` Retiro de las dos copias muertas de `VirtualScroll` | Eliminados `js/modules/components/VirtualScroll.js` y `js/modules/ui/VirtualScroll.js`; limpiados `js/app.js`, `sw.js` y `sw-precache-manifest.js` | `CloudReconcileModal.test.js` (`REQ-R1D-03`) + `ServiceWorkerPrecacheManifest.test.js` | ✅ |
| `REQ-R1D-04` Retiro de `ExtractedDashboard.js` y asignación duplicada en `js/app.js` | Eliminado `ExtractedDashboard.js`; retirada línea duplicada `window.deletePosition = EmployeesUI.deletePosition;` en `js/app.js` | `CloudReconcileModal.test.js` (`REQ-R1D-04`) | ✅ |
| `REQ-R1D-05` Exclusiones de prototipos, pruebas/capturas y docs internos en `dist/` | `scripts/build.cjs` (`EXCLUDED`: `Onboarding-funcional.html`, `_mobile_preview.html`, `pruebas`, `screenshots`, `design.md`, `ROADMAP_BASE_SA_MINI_INTEGRACION.md`, `README.md`) | `BuildScript.test.js` (`REQ-R1D-05`) + `ServiceWorkerPrecacheManifest.test.js` + chequeo `dist/` (0/11 fugas) | ✅ |

### 3. Alineación de Contract Tests (Cierre de Suite Completa)
Al ejecutar `npm test` completo tras 1C–1D afloraron 2 contract tests regex previos a Slice 1C (no detectados por `--findRelatedTests` al leer código vía `fs.readFileSync`):
- `js/tests/AttendanceHoursProductionContractTests.js`: actualizado para aceptar coerción `toFiniteNumber(att.hoursWorked)` en `AdvancedAttendanceModal.js` conservando el normalizador canónico `normalizeRegularHoursPerDay(...)` y prohibiendo `regularHoursPerDay || 8` / `?? 8`.
- `js/tests/DeleteEmployeeWiringTests.js`: actualizado para aceptar el escape Poka-Yoke `SafeHtml` (plantilla `html` con `${emp.name}` y sin `unsafeHtml` sobre `emp.name`) en `EmployeesList.js`.

### 4. Evidencia de Gates de Cierre (Run 1 Completo)
- **Slice 1D TDD (`CloudReconcileModal.test.js`, `BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js`):** **3/3 suites PASS**, **17/17 tests PASS**.
- **Suite completa (`npm test -- --silent`):** **770/770 suites PASS**, **8,003/8,003 tests PASS** (`0` fallos, `0` omitidos, `215.806 s`).
- **Verificadores Script-First:** `verify_slice1a.mjs` (`ok: true`, `reqCount: 8`, `389 ≤ 400`), `verify_slice1b.mjs` (`ok: true`, `reqCount: 6`, `341 ≤ 400`), `verify_slice1c.mjs` (`ok: true`, `reqCount: 5`, `283 ≤ 400`), `verify_slice1d.mjs` (`ok: true`, `reqCount: 5`, `121 ≤ 400`).
- **`npm run lint:state`:** PASS — **332** escrituras directas a `state` en 23 archivos (baseline 336, `0` deuda nueva; `js/app.js` bajó `236 → 235`).
- **`node scripts/build.cjs`:** PASS — **514** módulos → `js/app.js` (**3,494 KB**), **29** activos precacheados; verificación directa confirmó **0/11** rutas excluidas/eliminadas en `dist/`.
- **`node scripts/release-manifest.cjs --check`:** PASS (código 0); `--release` (`npm run test:release`) requiere incremento de `APP_VERSION` (`> 1.7.168`) + `CHANGELOG`, diferido hasta aprobación explícita de commit (`ask-always`).

---

## Día del Juicio Consolidado (`1C + 1D` — Piloto modelo `flash`)

### 1. Ronda 0 — Evaluación Adversarial Dual Ciega (`2` jueces `flash` sobre `scratch/target_1cd.diff`)
- **Hallazgos confirmados severos (`CONF-01..04`, consenso A + B):**
  - `CONF-01` [`LoansController.js`](../../js/modules/features/loans/LoansController.js): `submitNewLoan` enviaba `<br><br>` y `escapeHTML(similar.concept/startDate)` como string plano a `window.showConfirm` (`Modal.confirm`).
  - `CONF-02` [`MiniImportDateGuard.js`](../../js/modules/features/attendance/MiniImportDateGuard.js): `confirmMiniImportDates` y `hireIssuesHtml` pasaban HTML crudo y `escapeHTML(...)` como string plano a `Modal.confirm`.
  - `CONF-03` [`js/app.js`](../../js/app.js): confirmación de saneamiento inicial pasaba `<strong>` y `<br><br>` como string plano a `Modal.confirm`.
  - `CONF-04` [`js/app.js`](../../js/app.js): `handleLocalOwnerMismatch` pasaba `<b>${escapeHTML(user.email || user.uid)}</b>` y `<br><br>` como string plano a `Modal.confirm`.
- **Hallazgo sospechoso autorizado (`SUSP-01`, 1 juez):** [`HelpTooltip.js`](../../js/modules/components/HelpTooltip.js) pasaba `safeBody` pre-escapado con `<br>` como string plano a `Modal.alert`.
- **Warnings / endurecimiento incluidos:** [`Modal.js`](../../js/modules/components/Modal.js) (`_txt`, `_btnCls`, `ariaRaw` en `Modal.prompt`), [`PettyCashUI.js`](../../js/modules/features/pettycash/PettyCashUI.js) (`https?://` en `_safeReceiptUrl` y guardia `!safeSourceUrl` en `pcViewReceipt`), [`CloudReconcileModal.js`](../../js/modules/ui/CloudReconcileModal.js) (`!Array.isArray(cloud)` y guardia `_inFlight` en funciones ≤41 líneas), [`AdvancedAttendanceModal.js`](../../js/modules/ui/modals/AdvancedAttendanceModal.js) (`toFiniteNumber` en `saveAdvancedAttendance`), y cobertura en `HelpTooltipTests.js`, `Slice1CXssRegression.test.js` y `CloudReconcileModal.test.js`.

### 2. Correcciones Ronda 1 (`Rojo → Verde`) y Re-Juicio Acotado (`2` jueces `flash`)
- **TDD Rojo → Verde:** las nuevas aserciones fallaron en las 3 suites antes del parche (`3 failed, 3 total`) y pasaron al aplicar las correcciones mínimas (`round1_fix_1cd.diff`, 435 líneas con tests).
- **Re-juicio acotado Ronda 1 (`Judge A` + `Judge B` en `flash` sobre `scratch/ledger_1cd.md` + `scratch/round1_fix_1cd.diff`):** ambos jueces marcaron **los 10 ítems del ledger como `RESOLVED`** y reportaron **`NO SEVERE FINDINGS`** (solo `2` nits menores informativos sin impacto bloqueante).
- **Veredicto terminal:** **`JUDGMENT: APPROVED`** (`confirmed: 0`, `suspect: 0`, `contradiction: 0`, `info: 2` nits menores).

### 3. Gates Finales Verificados Post-Corrección & Telemetría del Piloto
- **Batería dirigida (8 suites críticas):** **8/8 suites PASS**, **86/86 tests PASS** (`13.895 s`).
- **Suite completa (`npm test -- --silent`):** **770/770 suites PASS**, **8,004/8,004 tests PASS** (`0` fallos, `0` omitidos, `245.051 s`).
- **Verificadores Script-First:** `verify_slice1a.mjs` (`ok: true`, `reqCount: 8`, `388 ≤ 400`), `verify_slice1b.mjs` (`ok: true`, `reqCount: 6`, `341 ≤ 400`), `verify_slice1c.mjs` (`ok: true`, `reqCount: 5`, `288 ≤ 400`), `verify_slice1d.mjs` (`ok: true`, `reqCount: 5`, `132 ≤ 400`).
- **`npm run lint:state`:** PASS (`332/336` escrituras directas a `state`).
- **`node scripts/build.cjs`:** PASS (`514` módulos → `js/app.js` `3,494 KB`, `29` activos precacheados).
- **`node scripts/release-manifest.cjs --check`:** PASS (código `0`; `--release` espera incremento de `APP_VERSION` / `CHANGELOG` al momento del commit).
- **Telemetría comparativa del piloto (`1C + 1D`):** **`4` subagentes `flash`** en total (`0` cazadores Script-First + `2` jueces Ronda 0 + `2` jueces Ronda 1) frente a **`10` subagentes** usados en `SDD + 1A + 1B` (`3` EGM + `2` JD 1A + `3` CF Security 1B + `2` JD 1B).
- **Cierre Release (`v1.7.169`):** versión `1.7.169` y `CHANGELOG` en [`AppVersion.js`](../../js/modules/config/AppVersion.js) / [`app-release.json`](../../app-release.json), `npm run build` + `npm run test:release` verificados, reglas piloto + subagentes limpios (sin skills extra ni Caveman) formalizadas en [`LIBRO-DE-DESARROLLO.md`](LIBRO-DE-DESARROLLO.md) y rama `feat/auditoria-ui-run-01` publicada lista para PR hacia `pre-produccion`.

---

## Corrección Post-Revisión PR `#440` (`P0` PWA + `2×P1` `CloudReconcile`)

### 1. Hallazgos Corregidos (`Rojo → Verde`)
- **`P0` Instalación y actualización PWA ([`sw.js`](../../sw.js) + [`BuildScript.test.js`](../../js/tests/BuildScript.test.js)):** retiradas las 5 referencias obsoletas `./screenshots/*.png` en `APP_SHELL` (L214–224) y `screenshots/.*` en `isUiAsset` (L385) que rompían `PREPARE_APP_UPDATE` al ser excluidas de `dist/` por [`scripts/build.cjs`](../../scripts/build.cjs); añadida prueba de coherencia `dist/` vs `APP_SHELL` y `sw-precache-manifest.js`.
- **`P1` Respaldo garantizado ([`CloudReconcileModal.js`](../../js/modules/ui/CloudReconcileModal.js)):** el proveedor por defecto ahora falla explícitamente si falta `globalThis.createFirebaseSnapshot` o si no devuelve un `snapshotId` confirmado, bloqueando toda eliminación previa sin respaldo.
- **`P1` Drift concurrente y aislamiento cuenta/obra ([`CloudReconcile.js`](../../js/modules/services/CloudReconcile.js) + [`CloudReconcileModal.js`](../../js/modules/ui/CloudReconcileModal.js) + [`CloudReconcileTests.js`](../../js/tests/CloudReconcileTests.js) + [`CloudReconcileModal.test.js`](../../js/tests/CloudReconcileModal.test.js)):** añadidas cotas `allowedDeleteIds`, `abortOnDrift`, `verifyScope` (verificando UID de sesión, `peekEntityScope().projectId` y huella de IDs locales antes de mostrar confirmación, tras confirmar y tras el snapshot) y guardia `!Array.isArray(cloudListRaw)` en `loadAll()`.

### 2. Verificación Local en Chromium Real y Gates
- **Suites Jest dirigidas (7 suites):** **7/7 suites PASS**, **50/50 tests PASS**.
- **Checks reales en Chromium (`/usr/bin/google-chrome`) del workflow `.github/workflows/test.yml`:**
  - `npm run test:pwa-launch`: **PASS** (`/` y `/nested/`, online y offline).
  - `npm run test:app-updates`: **PASS**.
  - `npm run test:loan-history-layout`: **PASS**.
  - `npm run test:loans-load-time`: **PASS**.
  - `npm run test:payroll-controls`: **PASS**.
  - `node scripts/check-project-actions.cjs`: **PASS** (`320px`, `390px`, `1280px`).
  - `npm run test:payroll-filter`: **PASS** (`320px`, `390px`, `1280px`).
  - `npm run test:payroll-history-print`: **PASS** (`390px`, `1280px`).
- **Suite completa (`npm test -- --silent`):** **770/770 suites PASS**, **8,008/8,008 tests PASS** (`0` fallos, `0` omitidos, `201.476 s`).
- **Build, verificadores y deuda:** `npm run build` (**514** módulos → `js/app.js` **3,497 KB**, **29** activos precacheados), `verify_slice1a..1d.mjs` todos `ok: true`, `npm run lint:state` (`332/336`) y publicación **`v1.7.170`** en `feat/auditoria-ui-run-01` (PR `#440` → `pre-produccion`).



