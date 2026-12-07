# Tareas SDD: Auditoría UI/UX — Run 2 (`#424`, CSP `2-C` y Cero Handlers Inline)

> **Estado:** Implementado y verificado en A2, con cierre pendiente, sobre rama `feat/auditoria-ui-run-02` (base `pre-produccion` @ `e3e4fec`).
> **Política:** `ask-always` — pedir confirmación al usuario antes del **Día del Juicio consolidado (GPT Luna)**, antes de `git commit`/`push` y antes de abrir PR hacia `pre-produccion`.

---

## 0. Preparación y Baseline (Verde)
- [x] 0.1 Verificar que la rama actual es `feat/auditoria-ui-run-02` alineada con `origin/pre-produccion` (`v1.7.170`).
- [x] 0.2 Leer `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md`, `openspec/changes/auditoria-ui-run-02/` (`proposal.md`, `specs/run-02-spec.md`, `design.md`) y `docs/auditoria-ui/run-02-bitacora.md`.
- [x] 0.3 Verificar baseline local: `npm run lint:state` (`332/336`) y `npx jest js/tests/HeadersFileTests.js js/tests/BuildScript.test.js js/tests/ServiceWorkerPrecacheManifest.test.js js/tests/NotificationActionsTests.js js/tests/Slice1BXssRegression.test.js`.
- [x] 0.4 Crear en `scratch/` (fuera del repo) el script verificador deterministic **Script-First TDD** (`Rojo → Verde`) que audite: `<script>` inline en `.html` publicados, atributos DOM `on*=` en `js/` (excl. `js/tests/`), `href="javascript:"`, `eval`/`new Function`/`setTimeout("...")`, presencia de IP dev en `_headers`, cabeceras `2-C`, y funciones modificadas `≤60` líneas.

---

## 1. Sub-run 2A — `_headers` (sin IP dev), Scripts de `index.html` y Base de Delegación (`#424`)
- [x] 2A.1 (**ROJO**) Actualizar pruebas para exigir ausencia de `http://100.91.16.14:5678/...` en `_headers`, carga externa de los 3 scripts de `index.html` (`js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js`) sin romper `REQ-R1B-06` (`Slice1BXssRegression.test.js`) ni `NotificationActionsTests.js`, y listener en fase de captura para `error` en `<img>` (`data-img-fallback`). Confirmar fallo inicial.
- [x] 2A.2 (**VERDE**) Retirar `http://100.91.16.14:5678/webhook/sa-voice-v1-dev` de `_headers` (`REQ-R2A-01`).
- [x] 2A.3 (**VERDE**) Extraer los 3 `<script>` de `index.html` a `js/boot-error-guard.js`, `js/test-loader.js` y `js/sw-register.js`; verificar `privacy.html` y `delete-account.html` limpios (`REQ-R2A-02`, `REQ-R2A-04`).
- [x] 2A.4 (**VERDE**) Establecer la base de delegación allowlisted (`error` en captura para `<img>`, `submit` preventivo, helpers compartidos) sin despacho abierto `window[dataset]` ni nuevas escrituras a `state` (`REQ-R2A-03`).
- [x] 2A.5 Ejecutar `npm run sw:precache && npm run build` y validar suites de 2A + `npm run test:pwa-launch`. Registrar métricas en `run-02-bitacora.md`.

---

## 2. Sub-run 2B — Migración `js/app.js`, Préstamos y `ExportMenu` (`103` handlers, `#424`)
*(Si el diff lógico neto supera `400` líneas, dividir ordenadamente en 2B-1 y 2B-2 para respetar la regla 7-C.)*
- [x] 2B.1 (**ROJO → VERDE**) Migrar `js/app.js` (**34**: `onmouseover`/`onmouseout`/`onchange`/`oninput` en `L2728`, `L3212-3594`, `L4884-4892`, `L6971-7056`, `L7615`) sin tocar las zonas de PR `#422` (`L214`, `L4365-4496`) ni subir `lint:state`, más `ExportMenu.js` (**16** hover → CSS `:hover`) (`REQ-R2B-01`).
- [x] 2B.2 (**ROJO → VERDE**) Migrar los 5 archivos de Préstamos (**53** handlers totales) (`REQ-R2B-02`, `REQ-R2B-03`):
  - `LoansLedger.js` (**30**)
  - `LoanAccountView.js` (**10**)
  - `LoanExportPanel.js` (**7**)
  - `LoanHistoryPanel.js` (**3**, incluye `onkeydown`)
  - `LoanPortfolioList.js` (**3**)
- [x] 2B.3 Verificar tests unitarios de `js/app.js` / Préstamos / `ExportMenu`, `npm run lint:state`, `npm run test:loans-load-time` y `npm run test:loan-history-layout` con `CHROMIUM_PATH=/usr/bin/google-chrome`. Registrar en `run-02-bitacora.md`.

---

## 3. Sub-run 2C — Migración Nómina, Caja Chica, Empleados, Asistencia y Perfil (`55` handlers, `#424`)
- [x] 3.1 (**ROJO → VERDE**) Migrar Nómina (**20**): `PayrollUI.js` (**18**), `PayrollAdjustmentScheduled.js` (**1** `onsubmit`), `PayrollLoansDesktop.js` (**1** `onchange`) (`REQ-R2C-01`).
- [x] 3.2 (**ROJO → VERDE**) Migrar Caja Chica (**18**): `PettyCashUI.js` (**13**), `PettyCashReceiptEditor.js` (**4** incl. `onfocusin`), `PettyCashScreen.js` (**1**), actualizando las 3 suites acopladas (`PettyCashScreenWiring.test.js`, `PettyCashReceiptEditor.test.js`, `PettyCashScreen.test.js`) para probar eventos reales (`REQ-R2C-02`).
- [x] 3.3 (**ROJO → VERDE**) Migrar Empleados, Asistencia y Perfil (**17**): `EmployeesUI.js` (**7**), `HolidayService.js` (**6** hover CSS), `ProfileTabs.js` (**4** hover CSS) (`REQ-R2C-03`).
- [x] 3.4 Verificar tests unitarios + Chromium real (`test:payroll-controls`, `test:payroll-filter`, `test:payroll-history-print`, `test:pettycash-search`, `test:photo-viewer`). Registrar en `run-02-bitacora.md`.

---

## 4. Sub-run 2D — Últimos `22` Handlers, Doble Cabecera CSP (`2-C`) y Validación Real (`#424`)
- [x] 4.1 (**ROJO → VERDE**) Migrar los **10 archivos restantes (22 handlers)** (`REQ-R2D-01`):
  - `SettingsDataTab.js` (**6**), `SettingsCalendarTab.js` (**3**), `SettingsGeneralTab.js` (**2**)
  - `OnboardingView.js` (**3** `onerror`), `Header.js` (**1** `onerror`)
  - `NoteEditorModal.js` (**2**), `VoiceNoteModal.js` (**2**), `NotesCenter.js` (**1**), `SearchComponent.js` (**1**), `ProjectCreateUI.js` (**1** `onsubmit`)
  - Migrar las 3 suites acopladas (`SettingsBehaviorRegressions.test.js`, `IconSetCommitTests.js`, `AuthHeaderTests.js`).
- [x] 4.2 (**VERDE**) Promover `_headers` a **Decisión #2 = `2-C`** (`Content-Security-Policy` enforcing para scripts `'self'` sin `'unsafe-inline'`/`'unsafe-eval'` ni IP dev + `Content-Security-Policy-Report-Only` estricta sin `'unsafe-inline'` en `style-src`) (`REQ-R2D-02`).
- [x] 4.3 (**ROJO → VERDE**) Adaptar `js/tests/HeadersFileTests.js` para validar ambas cabeceras por separado y añadir el guard permanente `js/tests/Run2CspCompliance.test.js` (`0` `<script>` inline en `.html` publicados, `0` atributos `on*=` y `0` `href="javascript:"` en `js/`) (`REQ-R2D-03`).
- [x] 4.4 (**VERDE**) Actualizar `APP_VERSION` (`1.7.171` o `> vigente en pre-produccion`) y `CHANGELOG[0]` en `js/modules/config/AppVersion.js` conservando entradas históricas intactas.

---

## 5. Cierre, Día del Juicio y Verificación Final
- [x] 5.1 Ejecutar verificador Script-First en `scratch/` (`ok: true`, `0` handlers inline, `0` scripts inline).
- [x] 5.2 Ejecutar suite completa **`npm test -- --silent`** (todos los suites/tests, NO solo `--findRelatedTests` para capturar contract tests `fs.readFileSync`).
- [x] 5.3 Ejecutar **`npm run lint:state`** (`≤336`, sin deuda nueva), **`npm run sw:precache -- --check`**, **`npm run build`**, y validación Chromium real en `dist/` con cabeceras `_headers` confirmando **`0` eventos `securitypolicyviolation` de `script-src`/`script-src-elem`/`script-src-attr`** + batería Chromium CI de `.github/workflows/test.yml` (`REQ-R2D-04`).
- [x] 5.4 **Pedir confirmación al usuario (`ask-always`)** antes de lanzar el **Día del Juicio consolidado** (modelo GPT Luna, 2 jueces paralelos limpios sin skills extra ni Caveman, máx. 2 rondas).
- [ ] 5.5 Actualizar `docs/auditoria-ui/run-02-bitacora.md` y `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md` tras `JUDGMENT: APPROVED`, pedir confirmación para commit/push (ejecutando post-commit `git checkout -- sw.js js/modules/config/BuildInfo.js && npm run build`) y abrir PR de `feat/auditoria-ui-run-02` → `pre-produccion` para revisión del Coordinador-Verificador.

### Estado al 7 de diciembre de 2026

- Rama preparada en `f3aecea`. Se integró localmente `origin/pre-produccion` @ `9d092045` (PR #446) y se preparó `v1.7.172`. El índice valida el manifiesto de release, con la validación de `HEAD` pendiente del commit autorizado.
- Suite completa en verde con 773 suites y 8,041 pruebas. Chromium con las dos cabeceras reales registró 0 eventos de scripts. El fallo de Mini a 320 px se reprodujo en `9d092045` y se corrigió dejando el pie de navegación en el flujo de la ficha individual en móvil. `test:mini-review-layout` aprobó tras la corrección, junto con las otras 15 comprobaciones de Chromium del workflow.
- La revisión de longitud detectó 33 funciones heredadas que superaban 60 líneas físicas antes de la migración y ahora tienen cambios de marcado. Las funciones agregadas cumplen el límite. Ese inventario se utilizó para comprobar en rojo el límite aplicado a las funciones heredadas tocadas.

- Resultado de la primera ronda del Día del Juicio con GPT Luna: ambos jueces emitieron **CHANGES_REQUIRED** por las 33 funciones heredadas modificadas que exceden 60 líneas. La autorización de commit y publicación sigue pendiente.

- Refactorización autorizada tras la primera ronda: **Verde → Rojo → Verde**. Jest inicial 8,041/8,041, límite en rojo con 33 infracciones, refactor en 15 archivos, límite en verde con 0 infracciones y Jest final 8,041/8,041.

- Segunda ronda GPT Luna: **JUDGMENT: APPROVED**. Las 16 comprobaciones de Chromium dieron un resultado aprobado, con reintento documentado para Nómina. La bitácora y el Libro de Desarrollo se actualizaron. La autorización de commit, push y PR sigue pendiente.
