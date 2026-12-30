# Run 2 — Bitácora: `_headers`, Cero Handlers Inline y CSP `2-C` (`#424`)

> **Estado actual:** 🚧 **Implementado, con cierre pendiente** sobre rama `feat/auditoria-ui-run-02` (base `pre-produccion` @ `e3e4fec`, `v1.7.170`). Decisión **#2 = `2-C`** (Doble cabecera CSP) bloqueada por el usuario.

| Campo | Valor |
|---|---|
| Unidad | Run 2 — Sub-runs `2A`, `2B`, `2C`, `2D` |
| Rama | `feat/auditoria-ui-run-02` (base y destino PR: `pre-produccion`) |
| Spec SDD | `openspec/changes/auditoria-ui-run-02/` |
| Issue principal | `#424` (índice `#439`) |
| Sub-issues delegados | [#442 (2A)](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/442), [#443 (2B)](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/443), [#444 (2C)](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/444), [#445 (2D)](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/445) |
| Baseline verificado (`e3e4fec`) | `_headers:28` con IP dev `http://100.91.16.14:5678/webhook/sa-voice-v1-dev` + `Report-Only`; **`3` `<script>` inline** en `index.html` (`0` en `privacy.html` / `delete-account.html`); **`180` atributos DOM `on*=` en `26` archivos JS** (`onmouseover:30`, `onmouseout:30`, `onchange:73`, `oninput:35`, `onerror:5`, `onclick:3`, `onsubmit:2`, `onkeydown:1`, `onfocusin:1`); `lint:state` = `332/336`; versión base `1.7.170` |

---

## Inventario de Referencia (Baseline Pre-Ejecución)

| Sub-run | Archivos incluidos (`conteo` handlers) | Suites acopladas conocidas | Estado |
| :---: | :--- | :--- | :---: |
| **2A** | `_headers`, `index.html` (`3` `<script>`), `js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js`, delegación base (`capture error`, `submit`, allowlist) | `Slice1BXssRegression.test.js`, `NotificationActionsTests.js`, `BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js` | ✅ |
| **2B** | `js/app.js` (`34`), `LoansLedger.js` (`30`), `ExportMenu.js` (`16`), `LoanAccountView.js` (`10`), `LoanExportPanel.js` (`7`), `LoanHistoryPanel.js` (`3`), `LoanPortfolioList.js` (`3`) — Total: `103` | — *(cuidar no tocar zona PR `#422` en `js/app.js`)* | ✅ |
| **2C** | `PayrollUI.js` (`18`), `PettyCashUI.js` (`13`), `EmployeesUI.js` (`7`), `HolidayService.js` (`6`), `PettyCashReceiptEditor.js` (`4`), `ProfileTabs.js` (`4`), `PayrollAdjustmentScheduled.js` (`1`), `PayrollLoansDesktop.js` (`1`), `PettyCashScreen.js` (`1`) — Total: `55` | `PettyCashScreenWiring.test.js`, `PettyCashReceiptEditor.test.js`, `PettyCashScreen.test.js` | ✅ |
| **2D** | `SettingsDataTab.js` (`6`), `SettingsCalendarTab.js` (`3`), `OnboardingView.js` (`3`), `SettingsGeneralTab.js` (`2`), `NoteEditorModal.js` (`2`), `VoiceNoteModal.js` (`2`), `Header.js` (`1`), `NotesCenter.js` (`1`), `SearchComponent.js` (`1`), `ProjectCreateUI.js` (`1`) + `_headers` (`2-C`) — Total: `22` | `SettingsBehaviorRegressions.test.js`, `IconSetCommitTests.js`, `AuthHeaderTests.js`, `HeadersFileTests.js` | ✅ Migración y CSP |

---

## Sub-run 2A — `_headers`, Scripts de `index.html` y Base de Delegación

- `REQ-R2A-01–04`. El endpoint privado HTTP salió de `_headers`. El arranque, cargador de pruebas y registro del Service Worker se publican como 3 scripts externos y se incluyeron en el precache. Privacidad y eliminación de cuenta conservan 0 scripts y 0 eventos inline.
- La delegación usa mapas explícitos por evento, validación de índices y opciones, captura de errores de imágenes y prevención del envío de los formularios marcados. Chromium verificó la captura, el envío preventivo y el rechazo de una acción desconocida.
- Baseline en verde con 11 suites y 212 pruebas. Los 2 contratos de arranque fallaron al exigir archivos externos y volvieron a verde (5 suites de 2A, 54 pruebas). `test:pwa-launch` pasó en Chromium.

---

## Sub-run 2B — Migración `js/app.js`, Préstamos y `ExportMenu`

- `REQ-R2B-01–03`. Se migraron 103 atributos. Los controles de deducciones, bonos, adelantos, horas y préstamos usan callbacks registrados, y los estilos de hover usan CSS. El diff de 2B queda bajo 400 líneas, incluso contando altas y bajas de producción del bloque.
- Las regiones de `js/app.js` reservadas al PR #422 se compararon con `f3aecea` y coinciden. `test:loans-load-time` y `test:loan-history-layout` pasaron. `lint:state` mantiene 332 escrituras directas frente al máximo de 336.

---

## Sub-run 2C — Migración Nómina, Caja Chica, Empleados, Asistencia y Perfil

- `REQ-R2C-01–03`. Se migraron 55 atributos. Las suites de Caja Chica probaron el cambio de periodo, el selector de foto y los eventos `change` y `focusin` del editor. El recorrido fue verde → rojo con los nuevos contratos → verde en la suite final.
- Se verificaron en Chromium `test:payroll-controls`, `test:payroll-filter`, `test:payroll-history-print`, `test:pettycash-search` y `test:photo-viewer`.

---

## Sub-run 2D — Cierre Handlers Restantes, Doble Cabecera `2-C` y Validación Chromium CSP

- `REQ-R2D-01–03`. Se migraron los últimos 22 atributos y se validaron en DOM real los fallbacks de avatar y el selector de iconos. Los 60 atributos de hover de todo el Run se sustituyeron por clases CSS.
- `HeadersFileTests.js` valida las dos cabeceras por separado y la paridad de sus directivas. `Run2CspCompliance.test.js` protege el HTML publicado y el JS de producción. El verificador externo pasó de 3 scripts y 180 manejadores inline en la base a 0 de ambos y 0 enlaces `javascript:`.
- `REQ-R2D-04`. Chrome 153.0.8010.36 de A2 sirvió `dist/` con las dos cabeceras de `_headers` y registró 0 violaciones de scripts y 67 eventos de estilos de Report-Only. La repetición tras corregir Mini volvió a registrar 0 violaciones de scripts. Se usó el binario instalado en la caché de Puppeteer porque A2 carece de `/usr/bin/google-chrome`.

---

## Matriz de Trazabilidad Bidireccional (`REQ-R2*`)

| Requisito SDD | Implementación en Producción | Verificación | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R2A-01` Retirar IP dev HTTP de `_headers` | `_headers` | `HeadersFileTests.js` | ✅ |
| `REQ-R2A-02` Extraer 3 `<script>` de `index.html` a `'self'` | `index.html`, `js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js` | `Slice1BXssRegression.test.js`, `NotificationActionsTests.js`, `ServiceWorkerPrecacheManifest.test.js`, `BuildScript.test.js` | ✅ |
| `REQ-R2A-03` Delegación Poka-Yoke allowlisted + captura `error` | Base de delegación / `js/app.js` / módulos | Tests de delegación y regresión | ✅ |
| `REQ-R2A-04` Secundarias HTML limpias | `privacy.html`, `delete-account.html` | `Run2CspCompliance.test.js` | ✅ |
| `REQ-R2B-01` Migrar `js/app.js` (34) y `ExportMenu.js` (16) | `js/app.js`, `ExportMenu.js`, CSS | Tests unidad + `Run2CspCompliance.test.js` | ✅ |
| `REQ-R2B-02` Migrar 5 módulos de Préstamos (53) | `LoansLedger.js`, `LoanAccountView.js`, `LoanExportPanel.js`, `LoanHistoryPanel.js`, `LoanPortfolioList.js` | `test:loans-load-time`, `test:loan-history-layout`, `Run2CspCompliance.test.js` | ✅ |
| `REQ-R2B-03` Preservar `SafeHtml`/estado/Chromium en Préstamos | Módulos 2B | Suites Préstamos + `lint:state` | ✅ |
| `REQ-R2C-01` Migrar Nómina (20) | `PayrollUI.js`, `PayrollAdjustmentScheduled.js`, `PayrollLoansDesktop.js` | `test:payroll-controls`, `test:payroll-filter`, `test:payroll-history-print` | ✅ |
| `REQ-R2C-02` Migrar Caja Chica (18) + 3 suites | `PettyCashUI.js`, `PettyCashReceiptEditor.js`, `PettyCashScreen.js` | `PettyCashScreenWiring.test.js`, `PettyCashReceiptEditor.test.js`, `PettyCashScreen.test.js`, `test:pettycash-search`, `test:photo-viewer` | ✅ |
| `REQ-R2C-03` Migrar Empleados, Asistencia y Perfil (17) | `EmployeesUI.js`, `HolidayService.js`, `ProfileTabs.js`, CSS | Suites unidad + `Run2CspCompliance.test.js` | ✅ |
| `REQ-R2D-01` Migrar 10 archivos restantes (22) + 3 suites | Settings, Onboarding, Header, Notes, Search, ProjectCreateUI | `SettingsBehaviorRegressions.test.js`, `IconSetCommitTests.js`, `AuthHeaderTests.js` | ✅ |
| `REQ-R2D-02` Doble cabecera `2-C` en `_headers` | `_headers` | `HeadersFileTests.js` | ✅ |
| `REQ-R2D-03` Guard permanente anti-regresión CSP | `HeadersFileTests.js`, `Run2CspCompliance.test.js` | `npm test` | ✅ |
| `REQ-R2D-04` Validación Chromium CSP real + suite completa CI | `dist/` + `_headers` | Chromium CSP (`0` violaciones script), `npm test -- --silent`, CI Chromium | ✅ |


---

## Cierre del Run 2 y Día del Juicio consolidado (GPT Luna)

- 773 suites y 8,041 pruebas en verde. `sw:precache -- --check`, build y manifiesto de release sobre el índice aprobaron. El manifiesto contra `HEAD` se verificará después del commit. `v1.7.172` conserva el historial de `v1.7.171`, `v1.7.170` y `v1.7.169` tras integrar `pre-produccion` @ `9d092045`.
- Mini a 320 px. El fallo original también se reprodujo en `pre-produccion` @ `9d092045`. En la vista individual, el pie fijo interceptaba el clic en **Guardar selección**. El ajuste autorizado en `css/mini-attendance-onboarding.css` devuelve el pie de navegación al flujo normal en pantallas de hasta 640 px. La batería completa de Chromium aprobó sus 16 comprobaciones. A 320 × 900 y 320 × 640, la comprobación instrumentada confirmó que el clic real llega al botón y que aparece el ajuste de 9 horas al volver a la comparación.
- Las funciones nuevas cumplen el límite de 60 líneas. La comprobación física de funciones tocadas detectó 33 heredadas por encima del límite antes y después de los cambios de marcado. Ese inventario fue la base de la refactorización autorizada en el seguimiento del Día del Juicio.
- Día del Juicio autorizado y ejecutado con dos jueces GPT Luna en paralelo, en primera ronda y en solo lectura. Ambos emitieron **CHANGES_REQUIRED** por el máximo de 60 líneas en funciones heredadas modificadas. Entre los casos verificados están `PayrollGeneratorTab` (576), `renderLedgerOverview` (481) y `SettingsGeneralTab` (448). El inventario registra 33 funciones en 15 archivos.
- Los jueces revisaron el diff, las dos cabeceras CSP, la delegación y el cambio de Mini. Los gates objetivos siguen en verde: 8,041 pruebas Jest, 16 comprobaciones de Chromium y 0 violaciones de scripts. Una ejecución de Jest aprobada avisó que se forzó el cierre de un worker.
- El commit, push y PR hacia `pre-produccion` quedan pendientes del cierre del hallazgo y de sus respectivas autorizaciones.

### Refactorización autorizada tras la primera ronda

- **Verde.** Se repitió la suite completa sobre el candidato anterior: 773 suites y 8,041 pruebas aprobadas.
- **Rojo.** El control de longitud basado en el AST devolvió código 1 e identificó las 33 funciones heredadas modificadas que superaban 60 líneas.
- **Verde.** Se extrajeron secciones de marcado y cálculos delimitados en 15 archivos. El mismo control devuelve código 0, con 0 funciones modificadas o nuevas por encima del límite. La comparación de atributos declarativos literales coincide en los 15 archivos y las regiones protegidas del PR #422 coinciden con la base.
- Jest aprobó 773 suites y 8,041 pruebas. El build, el precache y `lint:state` aprobaron, con 332 escrituras directas. Chromium sobre `dist/` con las dos cabeceras volvió a registrar 0 violaciones de scripts.
- La segunda ronda con dos jueces GPT Luna terminó con **JUDGMENT: APPROVED**. Ambos verificaron el cierre del límite de 60 líneas y la evidencia de regresión disponible.
- Las 16 comprobaciones de Chromium pasaron en total. En Nómina se observó un fallo intermitente (`Node is detached from document` al intentar hacer clic) en la batería y en el primer reintento. El chequeo instrumentado y un reintento posterior con el script original aprobaron en cinco anchos, sin cambios de código ni del script. Los otros 15 chequeos pasaron en la batería.
- La versión `1.7.172` y su historial pasan el control de release sobre el índice. El commit, el control de release contra `HEAD`, el push y el PR hacia `pre-produccion` siguen pendientes.
