# Especificación SDD: Auditoría UI/UX — Run 4 (`#427`, Code-Splitting y `import()` Diferido)

Vocabulario normativo conforme a RFC 2119 (`MUST`, `SHALL`, `SHOULD`, `MAY`). Toda implementación y toda prueba DEBE referenciar explícitamente el identificador `REQ-*` correspondiente.

---

## Sub-run 4A — `code-splitting` en `scripts/build.cjs` y Precache PWA de Chunks (`#455`)

### `REQ-R4A-01`: Configuración `splitting: true` y `outdir` en `scripts/build.cjs`
`scripts/build.cjs` **MUST** cambiar `esbuild.buildSync` de `outfile` único a salida dividida manteniendo la ruta de entrada `./js/app.js` en `dist/index.html` y `sw.js`:
- `entryPoints: [path.join(root, 'js/app.js')]` (y únicamente entradas reales si fueran necesarias),
- `outdir: path.join(out, 'js')`,
- `entryNames: 'app'`,
- `chunkNames: 'chunks/[name]-[hash]'`,
- `splitting: true`,
- `format: 'esm'`, `target: 'es2020'`, `bundle: true`, `minify: true`, `sourcemap: 'linked'`, `external: ['https://*']`, `metafile: true`.

En desarrollo local (sin `dist/`), `index.html` **MUST** continuar ejecutando los módulos fuente ES directamente sin paso de compilación previo.

### `REQ-R4A-02`: Precache PWA 100 % completo de chunks emitidos (directos y transitivos)
- `scripts/sw-precache.cjs` **MUST** recolectar determinísticamente en `dist/` TODOS los archivos `dist/js/chunks/*.js` (además de `dist/js/app.js`, los módulos walkables desde `dist/index.html`, `dist/css/app-core.css`, `dist/css/features/*.css`, `dist/fonts/*.woff2` y `app-release.json`), garantizando que cualquier chunk compartido o importado de forma transitiva figure en `dist/sw-precache-manifest.js`.
- Ningún archivo `dist/js/chunks/*.js.map` **MUST** incluirse en `dist/sw-precache-manifest.js`.
- El modo desarrollo (`npm run sw:precache` sobre la raíz) **MUST** seguir pasando `npm run sw:precache -- --check` y `ServiceWorkerPrecacheManifest.test.js`.

- **Scenario: Navegación offline en primera instalación de PWA dividida**
  - **Given** una PWA recién instalada desde `dist/` cuya única página visitada en red fue la vista inicial (`attendance`)
  - **When** se corta por completo la conectividad de red y la persona abre una pantalla diferida (p. ej. Nómina, Diagnóstico o Mini import)
  - **Then** el Service Worker responde todos los `dist/js/chunks/*.js` necesarios y sus `dist/css/features/*.css` desde Cache Storage con HTTP `200`, sin errores de red ni pantalla en blanco.

### `REQ-R4A-03`: Migración controlada de `js/tests/BuildScript.test.js` (`Verde → Rojo → Verde`)
`js/tests/BuildScript.test.js` **MUST** actualizarse para validar el nuevo contrato dividido:
- `dist/js/app.js` **MUST NOT** importar rutas relativas de desarrollo (`./modules/...`, `../`) y **MAY** importar únicamente `./chunks/...` emitidos por `esbuild`.
- Todo `./chunks/*.js` referido por `dist/js/app.js` o por otros chunks en `dist/js/chunks/` **MUST** existir en `dist/js/chunks/` y figurar literalmente en `dist/sw-precache-manifest.js`.
- `dist/js/chunks/` **MUST** contener los chunks generados por `import()` dinámicos cuando existan y `precache.length` en `dist/` **SHOULD** mantenerse acotado respecto al monolito histórico de desarrollo (~390–569 archivos).

---

## Sub-run 4B — Modales y Flujos Bajo Demanda con `import()` Diferido (`#456`)

### `REQ-R4B-01`: Helper reutilizable `js/modules/utils/LazyModule.js`
Se **MUST** crear `js/modules/utils/LazyModule.js` cumpliendo Poka-Yoke, CSP `2-C` y NASA Power of 10 (`≤60` líneas por función, `0` escrituras directas a `state`):
- Cachea por clave/loader y deduplica cargas concurrentes mientras la promesa sigue en vuelo (`Map` de promesas).
- Si la carga falla (p. ej., chunk corrupto o pérdida transitoria), limpia la entrada fallida del caché para permitir reintento limpio en la siguiente invocación sin dejar estado colgado.
- Provee marcador/vista de carga accesible (`role="status"`, `aria-live="polite"`) con texto legible en español y opción de reintento cuando aplique en pestañas renderizadas síncronamente.
- **Regla estática obligatoria:** todo `import('...')` dinámico en código fuente **MUST** usar una cadena literal estática relativa (`import('./modules/...')`), nunca variables ni plantillas interpoladas, para que tanto `esbuild` `splitting: true` como `scripts/sw-precache.cjs` detecten el grafo completo.

### `REQ-R4B-02`: Carga diferida de modales y diagnósticos bajo demanda
Los siguientes flujos **MUST NOT** importarse estáticamente en el arranque de `js/app.js` y **MUST** cargarse vía `import()` literal únicamente al invocarlos:
1. **`MiniAttendanceImportModal.js`** (`window.openMiniAttendanceImport`): conserva firma, dependencias inyectadas, carga previa/paralela de CSS `'mini-import'` y comportamiento exacto al abrirse.
2. **`FirebaseDiagnosticsPanel.js`** + **`AccountObservationPanel.js`** + `lab/` (`window.syncCenterOpenFirebaseDiagnostics`): conserva `ensureCss('diagnostics')`, `readReport`, `readAccountReport`, `subscribeAccountContext`, `exportReport` y `version`.
3. **`P2PRosterUI.js`** (`window.openP2PRosterTransfer`, cierre y registro de listeners de header/actividad sin arrastrar QR/UI completa en `dist/js/app.js` salvo lo estrictamente requerido al inicializar o migrado a puente ligero).
4. **`DuplicatesScreenBoot.js`** (`DuplicatesScreen.js`) y **`ProjectDuplicatesScreenBoot.js`** (`window.startMaintenanceWizard`, `window.openProjectDuplicatesScreen`): conservan `ensureCss('projects-p2p')` y sus alias en `globalThis`/`window`.

### `REQ-R4B-03`: Desacoplamiento de `ProjectReconciliationUI.js` (todos sus importadores)
Dado que `ProjectReconciliationUI.js` (`2,902` líneas) es importado estáticamente por `js/app.js`, `ProjectsUI.js`, `SettingsDataTab.js` y `PettyCashUI.js` (`getProjectReconciliationSnapshot`, `renderProjectReconciliationBanner`, `renderProjectReconciliationSettingsAction`):
- Los auxiliares ligeros de estado, snapshot, banner y registro de acciones (`ProjectReconciliationStatus.js` o equivalentes, preservando re-exports compatibles si las pruebas existentes importan de `ProjectReconciliationUI.js` mediante entrada dedicada) **MUST** separarse de la UI pesada del modal de reconciliación (`openProjectReconciliation` / `openImportReconciliation`), de modo que el modal completo y sus ~2,500 líneas de UI/lógica interactiva solo se carguen bajo `import()` cuando la persona abre Reconciliación o Import Reconciliation.
- `MiniAttendanceWiringTests.test.js` (`L51`) y `ProjectReconciliationAppWiringR07.test.js` **MUST** migrarse limpiamente (`Verde → Rojo → Verde`) si verificaban la antigua sintaxis de import estático en `js/app.js`, manteniendo su cobertura funcional intacta.

---

## Sub-run 4C — Pestañas y Submódulos Pesados con `import()` Diferido (`#457`)

### `REQ-R4C-01`: Carga diferida de `AnalyticsUI.js`
- `js/app.js` **MUST NOT** importar estáticamente `AnalyticsUI.js` (`2,455` líneas) en el arranque cuando `state.activeTab` no es `'employee-report'` ni `'dashboard'`.
- Se **MUST** proveer un wrapper/proxy compatible para `AnalyticsUI.init(moduleContext)`, `window.AnalyticsUI` (usado por `DelegatedEvents` en `AnalyticsUI.selectStartDate`, `changeStartDatePickerMonth`, `exportEmployeeReportExcel`, etc.), y `ReportsTab()` que dispare la carga diferida una vez, muestre estado de carga accesible durante la primera apertura y ejecute `render()` al resolverse.

### `REQ-R4C-02`: Carga diferida de `PayrollUI.js` y desacople de `LoansLedger.js` / barrel `loans/index.js`
- `js/app.js` **MUST NOT** importar estáticamente `PayrollUI.js` (`5,768` líneas) ni `LoansLedger.js` (`2,506` líneas) en el bundle inicial de Asistencia.
- `js/modules/features/loans/index.js` y `PayrollUI.js` **MUST NOT** arrastrar estáticamente `LoansLedger.js` al arranque ni cuando solo se usa el generador de nómina o la migración `migrateAllAdvances`:
  - `migrateAllAdvances` (usada en arranque por `js/app.js` y en `PayrollUI.js`) y `selectLoansEmployee` (usada por el adaptador de Voz en `js/app.js:78`) **MUST** vivir/importarse sin arrastrar `LoansLedger.js` ni plantillas DOM de Cuentas por Cobrar.
  - Cuando `state.payrollViewMode === 'ledger'` (o se abre `window.openLoansLedgerFor`), `LoansLedger.js` y `LoansController.js` **MUST** cargarse vía `import()` literal con re-render automático.
- `PayrollDomActions.js`, `LoansDomActions.js`, `window.PayrollUI`, `window.copyExportJSON`, `window.downloadExportJSON`, `window.exportPayrollPDF`, `window.sendToSplitX` y los globales de préstamos **MUST** seguir operando de forma idéntica antes y después de cargar los chunks.

### `REQ-R4C-03`: Carga diferida de pantalla, cámara y editor de Caja Chica (`PettyCash`)
- Las funciones ligeras de arranque, sesión, cobertura y guardas (`startPettyCashSync`, `activatePettyCashSync`, `stopPettyCashSync`, `schedulePettyCashIdleStop`, `cancelPettyCashIdleStop`, `getPettyCashCatalogState`, `getPettyCashBackupCoverage`, `canCapturePettyCashReceipt`, respuestas de `registerPettyCashGlobals`) **MUST** permanecer disponibles sin incluir la vista completa (`PettyCashScreen`), `PettyCashCamera.js` ni `PettyCashCornerEditor.js` en el chunk inicial.
- Abrir la pestaña `pettycash` (`PettyCashTab`), abrir la cámara (`openReceiptCamera`) o abrir el editor de esquinas (`openCornerEditor` en `PettyCashStraightenFlow.js`) **MUST** cargar bajo demanda sus chunks vía `import()` literal.
- Todas las pruebas existentes de Caja Chica (incluyendo `PettyCashLazyDynamic415.test.js`, `PettyCashCamera.test.js`, `PettyCashScreenWiring.test.js`, `PettyCashEditorWiring.test.js`) **MUST** seguir pasando sin regresiones.

### `REQ-R4C-04`: Carga diferida de módulos pesados de Voz (`Voice*`)
- `VoiceMvpUI`, `VoiceSettingsUI`, `VoiceNameEnrollmentUI` y `VoicePettyCashUI` (`276.6 KiB` en `js/modules/features/voice/`) **MUST NOT** incluirse estáticamente en el bundle inicial de `dist/js/app.js`.
- `js/app.js` y `BottomNav` **MUST** interactuar mediante un puente ligero que conserve el contrato completo (`isAvailable`, `warmUp`, `releaseWarm`, `endHold`, `cancelHold`, `sa:voice-state`, `window.playVoiceLoanAudio`, `window.openVoiceSettings`, `window.openVoiceAudioStorage`) y cargue bajo demanda el chunk de voz cuando la función esté habilitada (`voiceMvpEnabled`) o sea invocada por la persona usuaria.

---

## Sub-run 4D — Guard Permanente, Validación Real en Chromium y Métricas (`#458`)

### `REQ-R4D-01`: Guard permanente `js/tests/Run4CodeSplitting.test.js`
Se **MUST** crear `js/tests/Run4CodeSplitting.test.js` ejecutando un build real en directorio temporal y verificando automáticamente:
1. Presencia de `splitting: true` en `scripts/build.cjs` y emisión de múltiples archivos en `dist/js/chunks/*.js`.
2. Reducción medible y sustancial de `dist/js/app.js` respecto al baseline pre-Run 4 (`3,648,582 B` / `3,563 KB` en `v1.7.175`, meta de reducción inicial significativa documentada con cota explícita).
3. Exclusión verificada en el chunk inicial (`dist/js/app.js` minificado) de marcadores propios de los módulos diferidos (`MiniAttendanceImportModal`, `PayrollUI`, `AnalyticsUI`, `LoansLedger`, `PettyCashCamera`, `openFirebaseDiagnostics`, `ProjectReconciliation` modal, `VoiceSettingsUI`).
4. Cobertura del 100 % de los `dist/js/chunks/*.js` dentro de `dist/sw-precache-manifest.js` (y cero `.map` en el manifiesto).

### `REQ-R4D-02`: Validación Chromium real (CI + offline + CSP `_headers` + cero regresiones)
- Los checks Chromium reales de `.github/workflows/test.yml` más `check-firebase-diagnostics.cjs` **MUST** pasar al 100 % con `0` errores de página, `0` infracciones CSP (`script-src`, `font-src`) y `0` solicitudes externas.
- Una comprobación real en Chromium sobre `dist/` sirviendo `_headers` **MUST** verificar que:
  - En arranque inicial sobre Asistencia solo se solicitan `app-core.css`, fuentes WOFF2 iniciales, `js/app.js` (y eventuales chunks compartidos de arranque, nunca los chunks diferidos de pestañas/modales inactivos),
  - Al navegar posteriormente en modo **offline** (PWA con Service Worker instalado), la carga dinámica de al menos un modal y una pestaña diferida funciona sin errores.

### `REQ-R4D-03`: Medición comparativa y release `v1.7.176`
- Se **MUST** medir antes (`v1.7.175`) vs después (`v1.7.176`) el tamaño exacto de `dist/js/app.js`, cantidad y peso de `dist/js/chunks/*.js`, y tiempo de parse/evaluación e interactividad (TTI) simulado con CPU throttling `4x` vía CDP en Chromium, documentando la tabla en `docs/auditoria-ui/run-04-bitacora.md`.
- Se **MUST** actualizar `APP_VERSION` a **`1.7.176`** con su entrada `CHANGELOG[0]` en `js/modules/config/AppVersion.js`, regenerar `app-release.json`, validar con `node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD` y actualizar `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md`.
