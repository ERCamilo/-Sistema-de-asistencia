# Tareas SDD: Auditoría UI/UX — Run 4 (`#427`, Code-Splitting y `import()` Diferido)

> **Estado:** Preparado para ejecución sobre rama `feat/auditoria-ui-run-04` (base `v1.7.175` @ `c557518a`, Sync PR `#459` → `pre-produccion`).
> **Política:** `ask-always` — pedir confirmación al usuario antes del **Día del Juicio consolidado (`flash`)**, antes de `git commit`/`push` y antes de abrir PR hacia `pre-produccion`.

---

## 0. Preparación y Baseline (Verde)
- [ ] 0.1 Confirmar rama `feat/auditoria-ui-run-04` alineada con el commit base (`c557518a`, `v1.7.175`) y que **PR [#459](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/459)** haya sido fusionado en `pre-produccion` antes de abrir el PR de Run 4.
- [x] 0.2 Leer `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md`, `openspec/changes/auditoria-ui-run-04/{proposal.md,specs/run-04-spec.md,design.md,tasks.md}` y `docs/auditoria-ui/run-04-bitacora.md`.
- [x] 0.3 Validar baseline local: `npm run lint:state` (`332/336`), `npm run sw:precache -- --check` (`569` activos), `npm run build` (`3,563 KB` / `530` módulos) y suites clave (`BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js`, `MiniAttendanceWiringTests.test.js`, `ProjectReconciliationAppWiringR07.test.js`, `PettyCashLazyDynamic415.test.js`, `Run3DirectCss.test.js`).
- [x] 0.4 Crear en `scratch/` (fuera del repo) un validador **Script-First TDD** (`Rojo → Verde`) que audite: ausencia de `import` estático de los módulos diferidos en `js/app.js`, uso exclusivo de literales en `import('...')`, presencia de `splitting: true` en `build.cjs`, cobertura 100 % de `dist/js/chunks/*.js` en `dist/sw-precache-manifest.js`, ausencia de referencias de esos módulos en el `dist/js/app.js` minificado y métricas antes/después.

---

## 1. Sub-run 4A — Code-Splitting en `scripts/build.cjs` y Precache PWA de Chunks ([#455](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/455))
- [x] 4A.1 (**Verde → Rojo → Verde**) Actualizar `js/tests/BuildScript.test.js` para validar la salida con `splitting: true` (`./chunks/*.js` permitidos, prohibición de `./modules/`, existencia de chunks y precache 100 % en `dist/sw-precache-manifest.js`) (`REQ-R4A-03`).
- [x] 4A.2 (**VERDE**) Actualizar `scripts/build.cjs` con `splitting: true`, `outdir: path.join(out, 'js')`, `entryNames: 'app'` y `chunkNames: 'chunks/[name]-[hash]'`, reportando además conteo y tamaño de chunks emitidos (`REQ-R4A-01`).
- [x] 4A.3 (**VERDE**) Actualizar `scripts/sw-precache.cjs` para recolectar e inspeccionar todos los archivos `dist/js/chunks/*.js` (directos y transitivos, excluyendo `.map`) dentro de `dist/sw-precache-manifest.js` (`REQ-R4A-02`).
- [x] 4A.4 Verificar `npm run sw:precache -- --check`, `npm run build`, `BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js`, `test:pwa-launch` y `test:app-updates`.

---

## 2. Sub-run 4B — Modales y Flujos Bajo Demanda (`#456`)
- [x] 4B.1 (**ROJO → VERDE**) Crear `js/modules/utils/LazyModule.js` (`≤60` líneas por función, caché/deduplicación, limpieza ante error, estado accesible `role="status" aria-live="polite"`, `0` escrituras a `state`) + pruebas unitarias (`js/tests/LazyModule.test.js`) (`REQ-R4B-01`).
- [x] 4B.2 (**ROJO → VERDE**) Diferir con `import()` literal en `js/app.js`:
  - `MiniAttendanceImportModal.js` (`window.openMiniAttendanceImport`) migrando el test estático en `MiniAttendanceWiringTests.test.js`,
  - `FirebaseDiagnosticsPanel.js` + `AccountObservationPanel.js` (`window.syncCenterOpenFirebaseDiagnostics`),
  - `P2PRosterUI.js` (stubs globales manteniendo el indicador del header ligero),
  - `DuplicatesScreenBoot.js` y `ProjectDuplicatesScreenBoot.js` preservando `Run3DirectCss.test.js` (`REQ-R4B-02`).
- [x] 4B.3 (**VERDE**) Desacoplar los auxiliares ligeros de `ProjectReconciliationUI.js` (usado por `js/app.js`, `ProjectsUI.js`, `SettingsDataTab.js` y `PettyCashUI.js`) de la carga del modal pesado (`openProjectReconciliation` / `openImportReconciliation`), manteniendo verde `ProjectReconciliationAppWiringR07.test.js` (`REQ-R4B-03`).
- [x] 4B.4 Ejecutar `npm run lint:state`, `npm run sw:precache -- --check`, `npm run build` y suites relacionadas + `test:mini-review-layout` + `check-firebase-diagnostics.cjs`.

---

## 3. Sub-run 4C — Pestañas y Submódulos Pesados (`#457`)
- [x] 4C.1 (**ROJO → VERDE**) Diferir `AnalyticsUI.js` en `js/app.js` con proxy compatible (`init`, `window.AnalyticsUI`, `ReportsTab()`, estado de carga + re-render automático y handlers delegados) (`REQ-R4C-01`).
- [x] 4C.2 (**ROJO → VERDE**) Diferir `PayrollUI.js` en `js/app.js` y desacoplar `LoansLedger.js` / `LoansController.js` del barrel `loans/index.js`, `js/app.js:78` (`selectLoansEmployee`) y del arranque de `PayrollUI.js` (`mode === 'ledger'` bajo demanda), conservando `migrateAllAdvances`, `PayrollDomActions`, `LoansDomActions` y globales `window.*` (`REQ-R4C-02`).
- [x] 4C.3 (**VERDE**) Separar la coordinación ligera de sync/cobertura de Caja Chica (`PettyCashUI`) del render de pantalla completa, `PettyCashCamera.js` y `PettyCashCornerEditor.js` (`PettyCashStraightenFlow.js`), cargando vista/cámara/editor bajo demanda vía `import()` sin romper `PettyCashLazyDynamic415.test.js` (`REQ-R4C-03`).
- [x] 4C.4 (**ROJO → VERDE**) Envolver `VoiceMvpUI`, `VoiceSettingsUI`, `VoiceNameEnrollmentUI` y `VoicePettyCashUI` bajo carga diferida manteniendo íntegro el contrato de `BottomNav`, `SettingsUI` y `window.*` (`REQ-R4C-04`).
- [x] 4C.5 Verificar `npm run lint:state` (`≤336`, 0 deuda nueva), `npm run sw:precache`, `npm run build` y suites focales de Nómina, Analítica, Préstamos, Caja Chica y Voz.

---

## 4. Sub-run 4D — Guard Permanente, Chromium Offline/CSP y Métricas (`#458`)
- [x] 4D.1 (**ROJO → VERDE**) Implementar `js/tests/Run4CodeSplitting.test.js` (`REQ-R4D-01`).
- [x] 4D.2 (**VERDE**) Medir peso del bundle inicial (`dist/js/app.js`), chunks emitidos (`dist/js/chunks/*.js`) y tiempos de parse/TTI con CPU `4x` en Chromium real sobre `dist/` bajo `_headers`; validar navegación **offline** de chunks tras primera instalación y correr todos los checks Chromium CI (`REQ-R4D-02`, `REQ-R4D-03`).
- [ ] 4D.3 Actualizar `APP_VERSION` a **`1.7.176`** + `CHANGELOG[0]` en `js/modules/config/AppVersion.js`, regenerar `sw-precache-manifest.js` + `dist/`, y verificar `node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD` (`REQ-R4D-03`).

---

## 5. Cierre, Día del Juicio y Entrega (`ask-always`)
- [x] 5.1 Ejecutar verificador Script-First en `scratch/` + suite Jest completa **`npm test -- --silent`** + **`npm run lint:state`** + **`npm run sw:precache -- --check`** + **`npm run build`** + **16 checks Chromium CI** + `check-firebase-diagnostics.cjs`.
- [x] 5.2 **Pedir confirmación al usuario (`ask-always`)** antes de invocar el **Día del Juicio consolidado** (2 jueces en paralelo con autorización previa en modelo **`flash`**, subagentes limpios **sin skills extra ni bloque Caveman**, máx. 2 rondas).
- [ ] 5.3 Completar `docs/auditoria-ui/run-04-bitacora.md` con tabla comparativa antes/después y actualizar `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md` tras `JUDGMENT: APPROVED`; pedir confirmación para commit (`BuildInfo.js`/`sw.js` sincronizados en AST4, validando `--base origin/pre-produccion`), push y apertura de PR hacia `pre-produccion` para revisión del Coordinador-Verificador.

La rama se verificó en `8dedea7b` sobre la base `v1.7.175`. Sigue pendiente confirmar con el usuario la integración del PR #459. La versión `v1.7.176` y sus manifiestos están generados y validados sobre el índice. Falta repetir la validación contra el commit autorizado.

El usuario autorizó GPT Luna en paralelo cuando `flash` no estaba disponible. Ambos jueces aprobaron el candidato pre-commit en segunda ronda. La recuperación del chunk de Nómina se reprodujo en Chromium y se verificó de rojo a verde.
