# Propuesta SDD: Auditoría UI/UX — Run 4 (`#427`, Code-Splitting en `build.cjs` y Carga Diferida `import()`)

**Estado:** Delegado por Coordinador — Listo para ejecución
**Rama:** `feat/auditoria-ui-run-04` (desde `chore/sync-main-421-to-pre-produccion` @ `c557518a` / Sync PR [#459](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/459); destino PR: `pre-produccion`)
**Issues vinculados:** `#427` (Code-splitting y carga diferida `import()`), índice `#439`
**Sub-issues delegados:** [#455](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/455) (`4A`), [#456](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/456) (`4B`), [#457](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/457) (`4C`), [#458](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/458) (`4D`)
**Política de entrega:** `ask-always` (ningún `git commit`, `git push`, Día del Juicio ni PR sin aprobación explícita del usuario)
**Versión base actual:** `v1.7.175` (`AppVersion.js` tras sync `#421`; próxima versión al implementar Run 4: `v1.7.176`)

---

## 1. Resumen Ejecutivo (Baseline Verificado en `c557518a`)

Tras optimizar el payload inicial de CSS y fuentes en el Run 3 (`PR #453`, CSS inicial `-79.0 %`), el siguiente cuello de botella principal en móviles Android de CPU limitada es JavaScript:

1. **Bundle monolítico único:** `scripts/build.cjs` compila **`530` módulos** (`551` archivos JS de producción = `7,223.4 KiB` en raíz) en un único **`dist/js/app.js` de `3,563 KB` (`3,648,582 B`)** con `esbuild` sin `splitting: true`.
2. **Cero carga diferida al arranque:** `js/app.js` (`9,077` líneas) contiene **`183` imports estáticos en cabecera** y **`0` `import()` dinámicos**. Aunque el usuario solo pase asistencia diaria, el navegador descarga, parsea y compila en el arranque pantallas completas que rara vez abre en esa sesión:
   - `MiniAttendanceImportModal.js`: `6,205` líneas (`294.7 KiB`)
   - `PayrollUI.js`: `5,768` líneas (`281.9 KiB`)
   - `PettyCashUI.js` + `PettyCashCamera.js` + `PettyCashCornerEditor.js`: `5,225` líneas (`268.9 KiB`)
   - `LoansLedger.js` (+ `LoansController.js`): `3,695` líneas (`204.4 KiB`)
   - `ProjectReconciliationUI.js`: `2,902` líneas (`159.1 KiB`)
   - `AnalyticsUI.js`: `2,455` líneas (`125.1 KiB`)
   - `voice/` (`VoiceUI`, `VoiceSettingsUI`, `VoiceNameEnrollmentUI`, `VoicePettyCashUI` y soporte): `3,492` líneas (`276.6 KiB`)
   - `FirebaseDiagnosticsPanel.js` + `AccountObservationPanel.js` + `FirebaseDiagnosticsModel.js` + `lab/`: `~99 KiB`
   - `P2PRosterUI.js`: `931` líneas (`48.5 KiB`) y `DuplicatesScreen.js`: `546` líneas (`27.0 KiB`)

---

## 2. Decisiones Bloqueadas Aplicables

| Decisión | Selección | Impacto en Run 4 |
| :---: | :--- | :--- |
| **1. Seguridad / XSS** | **1-B** (`SafeHtml`) | Todo placeholder/estado de carga o error de módulo diferido usa `html\`...\`` / texto seguro; cero `innerHTML` sin escapar. |
| **2. CSP (`_headers`)** | **2-C** (`script-src 'self'`, sin `'unsafe-inline'`) | Todos los chunks bajo `./js/chunks/*.js` son mismo origen (`'self'`), sin eval ni URLs inline. |
| **3. CSS / LazyCss** | **3-C** (`app-core.css` + `features/*.css`) | Mantener intacta la carga `ensureCss(...)` en cada punto de entrada diferido. |
| **7. Presupuesto** | **7-C** (`≤400` líneas lógicas / slice) | Run 4 se divide en **4 sub-runs (`4A`, `4B`, `4C`, `4D`)**. |
| **Protocolo Operativo** | Script-First + subagentes limpios | Verificación determinista en `scratch/`; Día del Juicio consolidado en modelo **`flash`** sin skills extra ni bloque Caveman, pidiendo confirmación previa al usuario (`ask-always`). |

---

## 3. Alcance por Sub-Runs

| Sub-run | Issue | Alcance | Requisitos |
| :---: | :---: | :--- | :--- |
| **4A** | [#455](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/455) | Activar `splitting: true` + `outdir` en `scripts/build.cjs`, precache completo de `dist/js/chunks/*.js` en `scripts/sw-precache.cjs` y migración de `BuildScript.test.js` | `REQ-R4A-01` .. `REQ-R4A-03` |
| **4B** | [#456](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/456) | Helper `LazyModule.js` y carga `import()` de modales/flujos bajo demanda (`MiniAttendanceImportModal`, `FirebaseDiagnosticsPanel` + `AccountObservationPanel`, `P2PRosterUI`, `DuplicatesScreenBoot`, `ProjectDuplicatesScreenBoot`, desacople de `ProjectReconciliationUI`) | `REQ-R4B-01` .. `REQ-R4B-03` |
| **4C** | [#457](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/457) | Carga `import()` + wrappers/proxies diferidos de pestañas y módulos pesados (`AnalyticsUI`, `PayrollUI`, `LoansLedger` / barrel `loans`, pantalla/cámara de `PettyCashUI` y módulos `voice/`) preservando `window.*` y `DelegatedEvents` | `REQ-R4C-01` .. `REQ-R4C-04` |
| **4D** | [#458](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/458) | Guard permanente `Run4CodeSplitting.test.js`, validación Chromium/PWA offline + CSP `_headers`, mediciones antes/después (chunk inicial + TTI/parse móvil 4x), bitácora y release `v1.7.176` | `REQ-R4D-01` .. `REQ-R4D-03` |

---

## 4. Fuera de Alcance y PRs en Pausa Coordinada

- **No rediseñar vistas, tablas ni flujos de Asistencia o Shell/Sidebar** (pertenecen a **Run 5 (`#428`, `#429`)** y siguientes).
- **No modificar esquemas de persistencia (`IndexedDB`, `localStorage`, Firestore) ni lógica de cálculo de nómina/préstamos/asistencia.**
- **No añadir dependencias npm externas** (`esbuild`, `jest`, `puppeteer-core` ya existen en `package.json`).
- **No alterar `.githooks/`** (verificar releases explícitamente con `--base origin/pre-produccion`).
- **PRs paralelos en pausa coordinada:** `#447` (`feat/android-settings-menu-20261207`) y `#422` (`feat/desktop-menu-only-20261207`) permanecen en pausa hasta después de Run 4 / Run 5.

---

## 5. Plan de Rollback

- Los módulos originales de desarrollo (`js/modules/...`) permanecen intactos en la raíz; si se requiere revertir un import diferido concreto, basta con restaurar su proxy o import estático de manera atómica por archivo sin tocar datos ni migraciones.
- Todos los chunks emitidos bajo `dist/js/chunks/*.js` quedan listados en `dist/sw-precache-manifest.js` y validados por `BuildScript.test.js` y `check-pwa-launch.cjs` para evitar errores 404 en actualizaciones o modo offline.
