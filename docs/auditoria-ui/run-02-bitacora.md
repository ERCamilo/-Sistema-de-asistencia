# Run 2 — Bitácora: `_headers`, Cero Handlers Inline y CSP `2-C` (`#424`)

> **Estado actual:** 🚧 **Delegado y listo para ejecución** sobre rama `feat/auditoria-ui-run-02` (base `pre-produccion` @ `e3e4fec`, `v1.7.170`). Decisión **#2 = `2-C`** (Doble cabecera CSP) bloqueada por el usuario.

| Campo | Valor |
|---|---|
| Unidad | Run 2 — Sub-runs `2A`, `2B`, `2C`, `2D` |
| Rama | `feat/auditoria-ui-run-02` (base y destino PR: `pre-produccion`) |
| Spec SDD | `openspec/changes/auditoria-ui-run-02/` |
| Issue principal | `#424` (índice `#439`) |
| Sub-issues delegados | *Por enlazar tras creación en coordinación* |
| Baseline verificado (`e3e4fec`) | `_headers:28` con IP dev `http://100.91.16.14:5678/webhook/sa-voice-v1-dev` + `Report-Only`; **`3` `<script>` inline** en `index.html` (`0` en `privacy.html` / `delete-account.html`); **`180` atributos DOM `on*=` en `26` archivos JS** (`onmouseover:30`, `onmouseout:30`, `onchange:73`, `oninput:35`, `onerror:5`, `onclick:3`, `onsubmit:2`, `onkeydown:1`, `onfocusin:1`); `lint:state` = `332/336`; versión base `1.7.170` |

---

## Inventario de Referencia (Baseline Pre-Ejecución)

| Sub-run | Archivos incluidos (`conteo` handlers) | Suites acopladas conocidas | Estado |
| :---: | :--- | :--- | :---: |
| **2A** | `_headers`, `index.html` (`3` `<script>`), `js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js`, delegación base (`capture error`, `submit`, allowlist) | `Slice1BXssRegression.test.js`, `NotificationActionsTests.js`, `BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js` | ⏳ |
| **2B** | `js/app.js` (`34`), `LoansLedger.js` (`30`), `ExportMenu.js` (`16`), `LoanAccountView.js` (`10`), `LoanExportPanel.js` (`7`), `LoanHistoryPanel.js` (`3`), `LoanPortfolioList.js` (`3`) — Total: `103` | — *(cuidar no tocar zona PR `#422` en `js/app.js`)* | ⏳ |
| **2C** | `PayrollUI.js` (`18`), `PettyCashUI.js` (`13`), `EmployeesUI.js` (`7`), `HolidayService.js` (`6`), `PettyCashReceiptEditor.js` (`4`), `ProfileTabs.js` (`4`), `PayrollAdjustmentScheduled.js` (`1`), `PayrollLoansDesktop.js` (`1`), `PettyCashScreen.js` (`1`) — Total: `55` | `PettyCashScreenWiring.test.js`, `PettyCashReceiptEditor.test.js`, `PettyCashScreen.test.js` | ⏳ |
| **2D** | `SettingsDataTab.js` (`6`), `SettingsCalendarTab.js` (`3`), `OnboardingView.js` (`3`), `SettingsGeneralTab.js` (`2`), `NoteEditorModal.js` (`2`), `VoiceNoteModal.js` (`2`), `Header.js` (`1`), `NotesCenter.js` (`1`), `SearchComponent.js` (`1`), `ProjectCreateUI.js` (`1`) + `_headers` (`2-C`) — Total: `22` | `SettingsBehaviorRegressions.test.js`, `IconSetCommitTests.js`, `AuthHeaderTests.js`, `HeadersFileTests.js` | ⏳ |

---

## Sub-run 2A — `_headers`, Scripts de `index.html` y Base de Delegación
*(Completar al ejecutar: cambios realizados, pruebas Rojo → Verde, `sw:precache`, verificación `dist/`)*

---

## Sub-run 2B — Migración `js/app.js`, Préstamos y `ExportMenu`
*(Completar al ejecutar: presupuesto de líneas por slice, pruebas unitarias y Chromium Préstamos)*

---

## Sub-run 2C — Migración Nómina, Caja Chica, Empleados, Asistencia y Perfil
*(Completar al ejecutar: suites acopladas migradas, Chromium Nómina y Caja Chica)*

---

## Sub-run 2D — Cierre Handlers Restantes, Doble Cabecera `2-C` y Validación Chromium CSP
*(Completar al ejecutar: `HeadersFileTests.js`, `Run2CspCompliance.test.js`, conteo `0` `securitypolicyviolation` en scripts)*

---

## Matriz de Trazabilidad Bidireccional (`REQ-R2*`)

| Requisito SDD | Implementación en Producción | Verificación | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R2A-01` Retirar IP dev HTTP de `_headers` | `_headers` | `HeadersFileTests.js` | ⏳ |
| `REQ-R2A-02` Extraer 3 `<script>` de `index.html` a `'self'` | `index.html`, `js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js` | `Slice1BXssRegression.test.js`, `NotificationActionsTests.js`, `ServiceWorkerPrecacheManifest.test.js`, `BuildScript.test.js` | ⏳ |
| `REQ-R2A-03` Delegación Poka-Yoke allowlisted + captura `error` | Base de delegación / `js/app.js` / módulos | Tests de delegación y regresión | ⏳ |
| `REQ-R2A-04` Secundarias HTML limpias | `privacy.html`, `delete-account.html` | `Run2CspCompliance.test.js` | ⏳ |
| `REQ-R2B-01` Migrar `js/app.js` (34) y `ExportMenu.js` (16) | `js/app.js`, `ExportMenu.js`, CSS | Tests unidad + `Run2CspCompliance.test.js` | ⏳ |
| `REQ-R2B-02` Migrar 5 módulos de Préstamos (53) | `LoansLedger.js`, `LoanAccountView.js`, `LoanExportPanel.js`, `LoanHistoryPanel.js`, `LoanPortfolioList.js` | `test:loans-load-time`, `test:loan-history-layout`, `Run2CspCompliance.test.js` | ⏳ |
| `REQ-R2B-03` Preservar `SafeHtml`/estado/Chromium en Préstamos | Módulos 2B | Suites Préstamos + `lint:state` | ⏳ |
| `REQ-R2C-01` Migrar Nómina (20) | `PayrollUI.js`, `PayrollAdjustmentScheduled.js`, `PayrollLoansDesktop.js` | `test:payroll-controls`, `test:payroll-filter`, `test:payroll-history-print` | ⏳ |
| `REQ-R2C-02` Migrar Caja Chica (18) + 3 suites | `PettyCashUI.js`, `PettyCashReceiptEditor.js`, `PettyCashScreen.js` | `PettyCashScreenWiring.test.js`, `PettyCashReceiptEditor.test.js`, `PettyCashScreen.test.js`, `test:pettycash-search`, `test:photo-viewer` | ⏳ |
| `REQ-R2C-03` Migrar Empleados, Asistencia y Perfil (17) | `EmployeesUI.js`, `HolidayService.js`, `ProfileTabs.js`, CSS | Suites unidad + `Run2CspCompliance.test.js` | ⏳ |
| `REQ-R2D-01` Migrar 10 archivos restantes (22) + 3 suites | Settings, Onboarding, Header, Notes, Search, ProjectCreateUI | `SettingsBehaviorRegressions.test.js`, `IconSetCommitTests.js`, `AuthHeaderTests.js` | ⏳ |
| `REQ-R2D-02` Doble cabecera `2-C` en `_headers` | `_headers` | `HeadersFileTests.js` | ⏳ |
| `REQ-R2D-03` Guard permanente anti-regresión CSP | `HeadersFileTests.js`, `Run2CspCompliance.test.js` | `npm test` | ⏳ |
| `REQ-R2D-04` Validación Chromium CSP real + suite completa CI | `dist/` + `_headers` | Chromium CSP (`0` violaciones script), `npm test -- --silent`, CI Chromium | ⏳ |

---

## Cierre del Run 2 & Día del Juicio Consolidado (`flash`)
*(Completar tras aprobación del usuario y ejecución del Día del Juicio, suite completa, `npm run build`, `release-manifest` y PR hacia `pre-produccion`.)*
