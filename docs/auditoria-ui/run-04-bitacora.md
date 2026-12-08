# Run 4 — Bitácora: Code-Splitting en `build.cjs` y Carga Diferida `import()` (`#427`)

> **Estado actual:** 🚧 **Preparado y delegado sobre rama `feat/auditoria-ui-run-04`** (base `v1.7.175` @ `c557518a`, Sync PR [#459](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/459) → `pre-produccion`).

| Campo | Valor |
|---|---|
| Unidad | Run 4 — Sub-runs `4A`, `4B`, `4C`, `4D` |
| Rama | `feat/auditoria-ui-run-04` (destino PR: `pre-produccion`) |
| Spec SDD | `openspec/changes/auditoria-ui-run-04/` |
| Issue principal | [#427](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/427) (índice [#439](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/439)) |
| Sub-issues delegados | [#455](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/455) (`4A`), [#456](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/456) (`4B`), [#457](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/457) (`4C`), [#458](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/458) (`4D`) |
| Baseline verificado (`c557518a`) | `551` JS prod (`7,223.4 KiB`), `dist/js/app.js` = **`3,648,582 B` (`3,563 KB`)** (`530` módulos empaquetados, `0` chunks en `dist/js/chunks/`), `js/app.js` (`9,077` líneas, `431.3 KiB`, `183` imports estáticos, `0` `import()` dinámicos), `28` activos precacheados en `dist/` (`569` en dev), `791/791` suites / `8,180` tests Jest, `lint:state` `332/336`, versión base `1.7.175` |

---

## Inventario de Módulos Objetivo (`c557518a` / `v1.7.175`)

| Objetivo | Archivo(s) principal(es) | Sub-run | Líneas | Bytes / KiB fuente | Importadores estáticos iniciales |
| :--- | :--- | :---: | :---: | :---: | :--- |
| Importador Mini | `js/modules/ui/modals/MiniAttendanceImportModal.js` | `4B` | 6,205 | 301,738 B (294.7 KiB) | `js/app.js:128` |
| Reconciliación obras | `js/modules/features/projects/ProjectReconciliationUI.js` | `4B` | 2,902 | 162,911 B (159.1 KiB) | `js/app.js:233`, `ProjectsUI.js:16`, `SettingsDataTab.js:9`, `PettyCashUI.js:3` |
| Diagnóstico Firebase | `FirebaseDiagnosticsPanel.js` + `AccountObservationPanel.js` + `FirebaseDiagnosticsModel.js` + `lab/` | `4B` | 390+ | ~99 KiB | `js/app.js:6` |
| Transferencia P2P | `js/modules/features/p2p/P2PRosterUI.js` | `4B` | 931 | 49,618 B (48.5 KiB) | `js/app.js:231` |
| Duplicados / Obras rep. | `DuplicatesScreen.js` + `DuplicatesScreenBoot.js` + `ProjectDuplicatesScreenBoot.js` | `4B` | 623 | 31,344 B (30.6 KiB) | `js/app.js:412`, `ProjectsUI.js:22` |
| Nómina | `js/modules/features/payroll/PayrollUI.js` | `4C` | 5,768 | 288,709 B (281.9 KiB) | `js/app.js:212` |
| Analítica / Reportes | `js/modules/features/analytics/AnalyticsUI.js` | `4C` | 2,455 | 128,076 B (125.1 KiB) | `js/app.js:211` |
| Préstamos UI | `LoansLedger.js` + `LoansController.js` (`loans/`) | `4C` | 3,695 | 209,360 B (204.4 KiB) | `js/app.js:78,235` (`loans/index.js`), `PayrollUI.js:10-11` |
| Caja Chica UI + Cámara | `PettyCashUI.js` + `PettyCashCamera.js` + `PettyCashCornerEditor.js` | `4C` | 5,225 | 275,326 B (268.9 KiB) | `js/app.js:218`, `PettyCashStraightenFlow.js:19` |
| Voz | `js/modules/features/voice/` (`VoiceUI`, `VoiceSettingsUI`, `VoiceNameEnrollmentUI`, `VoicePettyCashUI`) | `4C` | 3,492 | 283,209 B (276.6 KiB) | `js/app.js:69,71,72,219` |

---

## Comparativa Antes y Después *(completar en Run 4D)*

| Métrica | Antes (`v1.7.175`) | Después (`v1.7.176`) | Delta |
|---|---:|---:|---:|
| Peso de `dist/js/app.js` (chunk inicial) | `3,648,582 B` (`3,563 KB`) | — | — |
| Cantidad de chunks en `dist/js/chunks/*.js` | `0` | — | — |
| Peso combinado de `dist/js/chunks/*.js` | `0 B` | — | — |
| `import()` dinámicos en `js/app.js` | `0` | — | — |
| Activos precacheados en `dist/` (`sw-precache-manifest.js`) | `28` | — | — |
| Parse/TTI móvil simulado (`CPU 4x` Chromium sobre `dist/`) | — ms | — ms | — |

---

## Registro de Ejecución y Hallazgos *(completar durante Run 4)*

*(Pendiente de ejecución en `feat/auditoria-ui-run-04`.)*
