# Propuesta SDD: Auditoría UI/UX — Run 2 (`_headers`, Handlers Inline y CSP `2-C`)

**Estado:** Delegado por Coordinador — Listo para ejecución
**Rama:** `feat/auditoria-ui-run-02` (desde `pre-produccion` @ `e3e4fec7`, destino PR: `pre-produccion`)
**Issues vinculados:** `#424` (CSP, `_headers` y handlers inline), índice `#439`
**Sub-issues delegados:** Se crean 4 sub-issues (`2A`, `2B`, `2C`, `2D`) enlazados en `#424`
**Política de entrega:** `ask-always` (ningún `git commit`, `git push`, Día del Juicio ni PR sin aprobación explícita del usuario)
**Versión base actual:** `v1.7.170` (`AppVersion.js` en `pre-produccion`; próxima versión al implementar Run 2: `> versión vigente en origin/pre-produccion`, actualmente `v1.7.171`)

---

## 1. Resumen Ejecutivo

El Run 2 cierra la deuda P0 de seguridad en superficie HTTP y ejecución de scripts en cliente (`#424`), partiendo del estado verificado post-Run-1 (`pre-produccion` @ `e3e4fec7`):

1. **`_headers` (`L28`)**: expone en `connect-src` la IP privada HTTP `http://100.91.16.14:5678/webhook/sa-voice-v1-dev`, autoriza `'unsafe-inline'` en `script-src` y opera únicamente en `Content-Security-Policy-Report-Only`.
2. **`index.html`**: conserva **3 bloques `<script>` inline** (`L16-72` fallback `window.onerror` / `onunhandledrejection`, `L147-173` cargador `?test` bajo demanda, `L176-181` registro del Service Worker). Las páginas estáticas secundarias publicadas (`privacy.html` y `delete-account.html`) ya tienen `0` `<script>` y `0` atributos `on*=`.
3. **Handlers inline en 26 archivos JS publicados**: existen **180 atributos DOM `on*=`** distribuidos así:
   - `onchange` (`73`), `oninput` (`35`), `onmouseover` (`30`), `onmouseout` (`30`), `onerror` (`5`), `onclick` (`3`), `onsubmit` (`2`), `onkeydown` (`1`), `onfocusin` (`1`).

---

## 2. Decisiones Bloqueadas Aplicables

| Decisión | Selección | Impacto en Run 2 |
| :---: | :--- | :--- |
| **2-C** | **Doble cabecera CSP en `_headers`** | `Content-Security-Policy` (**enforcing**): retira IP dev HTTP de `connect-src`, retira `'unsafe-inline'` y `'unsafe-eval'` de `script-src`, mantiene temporalmente `'unsafe-inline'` en `style-src` para no romper estilos hasta Runs 3–10. Simultáneamente, `Content-Security-Policy-Report-Only` (**telemetría**): idéntica pero sin `'unsafe-inline'` en `style-src` para medir estilos inline en Runs 3–10. |
| **1-B** | Núcleo `SafeHtml` + escape por defecto | Todo markup tocado durante la migración de atributos conserva `html\`...\`` / `escapeAttr()` / `safeUrl()` sin introducir nuevos sinks ni concatenación cruda. |
| **7-C** | Regla híbrida Google (`≤400` líneas lógicas por slice) | Run 2 se organiza en **4 sub-runs (`2A`, `2B`, `2C`, `2D`)**. Si `2B` (`103` handlers en `7` archivos) supera `400` líneas lógicas netas, el agente DEBE partir el diff en `2B-1` y `2B-2` al registrar/verificar slices. |
| **Protocolo Operativo** | Script-First + subagentes limpios | Caza y verificación 100 % Script-First en `scratch/`; Día del Juicio consolidado único al final del Run en modelo `flash` (sin skills extra ni bloque Caveman) pidiendo confirmación previa al usuario. |

---

## 3. Alcance por Sub-Runs

| Sub-run | Alcance exacto | Archivos principales | Conteo | Requisitos |
| :---: | :--- | :--- | :---: | :--- |
| **2A** | Retirar IP dev en `_headers`, mover 3 `<script>` de `index.html` a `'self'`, infraestructura Poka-Yoke de delegación (`capture error`, `submit`, `focusin`, allowlist) y pruebas acopladas | `_headers`, `index.html`, `js/boot-error-guard.js`, `js/test-loader.js`, `js/sw-register.js`, núcleo/delegación UI, `sw-precache-manifest.js` | `3` scripts inline + base delegación | `REQ-R2A-01` .. `REQ-R2A-04` |
| **2B** | Migrar handlers inline de núcleo `app.js`, Préstamos y `ExportMenu` (`:hover` CSS + delegación) | `js/app.js` (34), `LoansLedger.js` (30), `ExportMenu.js` (16), `LoanAccountView.js` (10), `LoanExportPanel.js` (7), `LoanHistoryPanel.js` (3), `LoanPortfolioList.js` (3) | `103` handlers en `7` archivos | `REQ-R2B-01` .. `REQ-R2B-03` |
| **2C** | Migrar handlers inline de Nómina, Caja Chica, Empleados, Asistencia y Perfil + sus 3 suites acopladas | `PayrollUI.js` (18), `PayrollAdjustmentScheduled.js` (1), `PayrollLoansDesktop.js` (1), `PettyCashUI.js` (13), `PettyCashReceiptEditor.js` (4 incl. `onfocusin`), `PettyCashScreen.js` (1), `EmployeesUI.js` (7), `HolidayService.js` (6), `ProfileTabs.js` (4) | `55` handlers en `9` archivos | `REQ-R2C-01` .. `REQ-R2C-03` |
| **2D** | Migrar 10 archivos restantes, promover doble cabecera `2-C` en `_headers`, actualizar `HeadersFileTests.js`, guard `Run2CspCompliance.test.js` y validación CSP en Chromium real | `SettingsDataTab.js` (6), `SettingsCalendarTab.js` (3), `SettingsGeneralTab.js` (2), `OnboardingView.js` (3), `Header.js` (1), `NoteEditorModal.js` (2), `VoiceNoteModal.js` (2), `NotesCenter.js` (1), `SearchComponent.js` (1), `ProjectCreateUI.js` (1), `_headers` | `22` handlers en `10` archivos + CSP `2-C` | `REQ-R2D-01` .. `REQ-R2D-04` |

---

## 4. Fuera de Alcance (No tocar en Run 2)

- No empaquetar ni minificar CSS ni cambiar fuentes/tipografía (`style=""` inline masivo pertenece a Runs 3–10; solo se sustituyen por clases `:hover` los estilos que estaban embebidos dentro de `onmouseover`/`onmouseout`).
- No activar code-splitting ni carga diferida en `scripts/build.cjs` (pertenece a Run 4 / `#427`).
- No modificar zonas de `js/app.js` afectadas por el PR abierto `#422` (`L214` imports de navegación ni `L4365-4496` `toggleSidebarFinancial`), que no tienen solapamiento con los 34 handlers inline de Run 2 (`L2728`, `L3212-3594`, `L4884-4892`, `L6971-7056`, `L7615`).
- No modificar `Onboarding-funcional.html` ni `_mobile_preview.html` (excluidos de `dist/` por `scripts/build.cjs:45`).
- No alterar lógica de negocio, cálculos de nómina/préstamos, esquemas IndexedDB/Firestore ni añadir dependencias npm.

---

## 5. Plan de Rollback

- Run 2 no altera esquemas persistidos en IndexedDB, `localStorage`, Firestore ni formatos de respaldo.
- La promoción CSP mediante **Decisión 2-C** mantiene `'unsafe-inline'` en `style-src` de la cabecera enforcing, evitando regresiones visuales de estilos inline existentes hasta que Run 3+ migre CSS.
- Si surgiera un bloqueo inesperado de terceros tras promover `Content-Security-Policy`, revertir la línea de cabecera en `_headers` (restaurando `-Report-Only` sin reintroducir la IP privada dev) o revertir de forma aislada el commit de delegación afectado recupera operación inmediata sin impacto en datos de usuario.
