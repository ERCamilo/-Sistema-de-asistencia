# Tareas SDD: Auditoría UI/UX — Run 1

## 0. Preparación y Baseline (Verde)
- [x] 0.1 Crear rama `feat/auditoria-ui-run-01` desde `pre-produccion`.
- [x] 0.2 Instalar dependencias (`pnpm install --frozen-lockfile`) y validar baseline (`DOMDiffTests`, `NameEscapingXssTests`, `RenderBatchingTests`, `BuildScript`, `npm run lint:state`).
- [x] 0.3 Redactar spec SDD en `openspec/changes/auditoria-ui-run-01/` e inicializar `docs/auditoria-ui/`.
- [x] 0.4 Ejecutar revisión **EGM Goldfish** (3 subagentes paralelos: Claridad, Ajuste al Código, Seguridad CF) y consolidar todos los Blockers/Majors en la spec.

## 1. Slice 1A — Núcleo `SafeHtml` (Poka-Yoke) + Fronteras + PBT (`#423`)
- [x] 1A.1 (**ROJO**) Implementar `js/tests/helpers/PropertyTest.js` (`mulberry32`, `MAX_SHRINK_STEPS = 200`, NASA P10, 0 deps npm).
- [x] 1A.2 (**ROJO**) Escribir `js/tests/SafeHtml.test.js` cubriendo `REQ-R1A-01`..`REQ-R1A-08` (incluyendo falsificación `.constructor`, `Object.prototype.raw`, `Object.create(null)`, `{"toString":"..."}`, arreglos dispersos, objetos falsificados en `DOMDiff`/`RenderManager`, `safeUrl` y ≥2,000 casos PBT en `jsdom`). Confirmar fallo inicial.
- [x] 1A.3 (**VERDE**) Implementar `js/modules/utils/SafeHtml.js` (`WeakMap` privado + `SAFE_HTML_PROTO` nulo congelado + `Object.freeze` + `safeUrl` + `coerceRawToString` + cotas NASA P10).
- [x] 1A.4 (**VERDE**) Actualizar `js/modules/utils/Sanitize.js` (re-export acíclico), `js/modules/utils/DOMDiff.js` (guardia real de `Node`), `js/modules/core/RenderManager.js` (`rootIdEquals` + `CSS.escape` seguro) y `js/modules/components/Modal.js` (`render` y `updateContent` para `SafeHtml`/`Node`). Confirmar tests en verde.
- [x] 1A.5 (**Script-First TDD**) Crear y verificar `Rojo → Verde` en `scratch/` el verificador automático de trazabilidad bidireccional, reglas NASA Power of 10, escaneo de sinks inseguros (`on*=${...}`, unquoted `=${...}`, `unsafeHtml`) y presupuesto de líneas (`≤400` netas en JS prod).
- [x] 1A.6 (**Día del Juicio**) Ejecutar revisión adversarial dual ciega (`jd-judge-a` + `jd-judge-b`) con lente CF Security sobre el diff inmutable de 1A; si hay hallazgos confirmados severos, aplicar TDD `Rojo → Verde` y re-juzgar (máx. 2 rondas).
- [x] 1A.7 Ejecutar gates completos (`npm test`, `npm run lint:state`, `npm run build`, `npm run test:release`) y actualizar bitácora; solicitar confirmación del usuario antes de commit/Slice 1B. (`release-manifest.cjs --check` en verde; `--release` espera bump de versión aprobado por el usuario al momento del commit por política `ask-always`).

## 2. Slice 1B — Cierre XSS en Vistas Principales (`#423`)
- [x] 2.1 (**Audit CF Security**) Confirmar todas las interpolaciones crudas y `on*` inline en `Header.js`, `AttendanceUI.js`, `EmployeesUI.js`, `AnalyticsUI.js`, `EmployeeProfileModal.js`, `ProfileTabs.js`, `EmployeeFloatingCard.js` e `index.html` (incluyendo helpers `ScrollService.js`, `LoansReadonlySection.js`, `ProfilePickers.js`, `CalendarView.js` y `EmployeeStatsService.js` vía fases 1–3).
- [x] 2.2 (**ROJO → VERDE**) Añadir tests de regresión XSS (`js/tests/Slice1BXssRegression.test.js`) y aplicar `escapeHTML`/`escapeAttr`/`safeUrl`/allowlists/`Object.hasOwn`/coerción `toFiniteNumber`/migración `data-*` en `on*` interpolados; usar DOM puro sin imports ni `innerHTML` en el fallback de `index.html`.
- [x] 2.3 (**Día del Juicio + Gates**) Doble juez ciego (`JUDGMENT: APPROVED` en Ronda 2), `npm test` (768/768 suites, 8,026/8,026 tests), `npm run lint:state` (332/336), `node scripts/build.cjs`, actualizar bitácora y pedir aprobación antes de commit o Slice 1C.

## 3. Slice 1C — Cierre XSS en `Modal.js`, Modales y Clima (`#423`)
- [x] 3.1 (**ROJO → VERDE, Piloto Script-First**) Añadir tests de regresión XSS ([`Slice1CXssRegression.test.js`](js/tests/Slice1CXssRegression.test.js)) y blindar `Modal.js` (`title`, `subtitle`, `buttons`, `confirm`, `alert`, `prompt`, `<noscript>` mXSS), `EmployeeModal`, `LeaderModal`, `PositionModal`, `AdvancedAttendanceModal`, `SnapshotDiffModal`, `IncomingChangeModal`, `OutgoingConflictModal`, `DataOpsModals`, `WeatherPanel` y llamadores `Modal`/`window.showConfirm`.
- [x] 3.2 (**Día del Juicio + Gates**) **JUDGMENT: APPROVED** en Ronda 1 consolidada (`1C + 1D`, modelo `flash`: `0` confirmed / `0` suspect tras `CONF-01..04`, `SUSP-01` y endurecimiento `Modal`/`PettyCashUI`/`AdvancedAttendanceModal`; suite completa `770/770` suites, `8,004/8,004` tests PASS).

## 4. Slice 1D — Código Muerto y Exclusiones de `dist/` (`#425`)
- [x] 4.1 (**Verde → Rojo → Verde**) Extraer `CloudReconcileModal.js` desde `MaintenanceUI.js`, conectar `DuplicatesScreenBoot.js` y migrar las 6 suites acopladas a `MaintenanceUI.js` (empezando por `NameEscapingXssTests.js` y `AttendanceCleanupWiringTests.js`) verificando cobertura equivalente en Verde.
- [x] 4.2 (**Pure-delete/move**) Retirar `MaintenanceUI.js`, imports duplicados en `js/app.js`, `VirtualScroll` duplicado, `ExtractedDashboard.js`, línea duplicada `js/app.js:1461` y excluir prototipos por ruta relativa en `scripts/build.cjs`.
- [x] 4.3 (**Día del Juicio + Gates**) **JUDGMENT: APPROVED** consolidado (`1C + 1D`, modelo `flash`), suite completa `770/770` suites / `8,004/8,004` tests PASS, `verify_slice1a..1d.mjs` `ok: true`, `lint:state` `332/336`, `v1.7.169` + `npm run build` + `npm run test:release` PASS y push en `feat/auditoria-ui-run-01` (PR hacia `pre-produccion` y cierre en `#439` sujetos a confirmación).
