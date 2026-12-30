# Diseño Técnico: Run 4 — Code-Splitting en `build.cjs` y Carga Diferida (`import()`)

## 1. Arquitectura de `esbuild` Splitting y `sw-precache.cjs` (Sub-run 4A)

### 1.1 Configuración en `scripts/build.cjs`
Actualmente `scripts/build.cjs` usa `outfile: path.join(out, 'js/app.js')`, lo cual es incompatible con `splitting: true` en `esbuild`. El cambio exacto requerido es:
```js
esbuild.buildSync({
    entryPoints: [path.join(root, ENTRY)],
    outdir: path.join(out, 'js'),
    entryNames: 'app',
    chunkNames: 'chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    target: 'es2020',
    minify: true,
    sourcemap: 'linked',
    legalComments: 'none',
    external: ['https://*'],
    logLevel: 'silent',
    metafile: true,
    allowOverwrite: true
});
```
- **Por qué funciona sin romper HTML/SW:** la entrada sigue publicándose exactamente en `dist/js/app.js` y los fragmentos compartidos/diferidos viven en `dist/js/chunks/[name]-[hash].js`.
- **Contabilidad en `build.cjs`:** reportar en log y `--json` tanto `bundleBytes` de `dist/js/app.js` como el conteo/peso total de chunks emitidos en `dist/js/chunks/*.js`.
- **Restricción crítica de `import()`:** **todo** `import('./...')` dinámico DEBE usar cadena literal estática (nunca `import(pathVar)` ni ``import(`./${name}.js`)``). Sin literal estático, `esbuild` no emite el chunk ni reescribe rutas y `scripts/sw-precache.cjs` no puede rastrear los módulos en desarrollo.

### 1.2 Precache completo de chunks en `scripts/sw-precache.cjs`
Cuando `esbuild` minifica código dividido, puede generar chunks compartidos (`chunks/chunk-XXXX.js`) importados transitivamente por varios módulos diferidos:
- En `scripts/sw-precache.cjs`, además de caminar imports estáticos y dinámicos desde `index.html`, agregar un escaneo explícito de `dist/js/chunks/*.js` (excluyendo `.map`) cuando exista el directorio `js/chunks` dentro de `root`:
  ```js
  const chunksDir = path.join(root, 'js/chunks');
  if (fs.existsSync(chunksDir)) {
      for (const entry of fs.readdirSync(chunksDir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.endsWith('.js')) walkModule(path.join(chunksDir, entry.name));
      }
  }
  ```
- Con esto queda matemáticamente garantizado que **100 % de los chunks emitidos** (directos y transitivos) entren en `dist/sw-precache-manifest.js`, manteniendo intacta la salida de `npm run sw:precache` sobre la raíz donde no existe `js/chunks`.

---

## 2. Contrato de `js/modules/utils/LazyModule.js`

Principios de diseño (`NASA Power of 10`, `CSP 2-C`, `lint:state` limpio):
1. Cada cargador recibe una clave única y una función `() => import('./ruta-literal.js')` definida por el llamador.
2. Cache interno `Map<string, { promise, mod }>`:
   - Si la promesa ya está resuelta, devuelve sincronamente o vía promesa microtask el módulo sin re-importar.
   - Si falla (`catch`), elimina la entrada del `Map` para permitir recuperación limpia al pulsar Reintentar y propaga o notifica de forma segura.
3. Provee un helper pequeño de placeholder/estado accesible para pestañas síncronas (`renderLazyStatus({ title, failed, action })` usando `SafeHtml` `html\`...\`` + `role="status"` + `aria-live="polite"` + botón con `data-app-fn` / handler registrado sin `on*=` inline).
4. **Regla estricta:** `LazyModule.js` y todos los wrappers nuevos deben aportar **`0` escrituras directas a `state`** (`npm run lint:state`).

---

## 3. Mapa de Carga Diferida e Importadores Secundarios Verificados

> **Advertencia crítica:** un único `import` estático olvidado en otro archivo fuerza a `esbuild` a mantener todo el submódulo dentro del chunk inicial (o a duplicar código en chunks compartidos). A continuación se documentan TODOS los puntos reales detectados sobre `c557518a`:

| Objetivo | Archivo / Carpeta | Peso / Líneas | Importadores actuales verificados | Estrategia de corte limpio |
| :--- | :--- | :---: | :--- | :--- |
| **Mini Import** | `js/modules/ui/modals/MiniAttendanceImportModal.js` | `294.7 KiB` / `6,205` | `js/app.js:128` | `4B`: cargar con `import('./modules/ui/modals/MiniAttendanceImportModal.js')` dentro de `window.openMiniAttendanceImport` en paralelo con `ensureCss('mini-import')` y consultas locales (IndexedDB/projectContext). Migrar regex de `MiniAttendanceWiringTests.test.js:51`. |
| **Diagnóstico Firebase** | `FirebaseDiagnosticsPanel.js` + `AccountObservationPanel.js` + `lab/` | `~99 KiB` | `js/app.js:6` (`openFirebaseDiagnostics`) | `4B`: cargar con `import('./modules/features/diagnostics/FirebaseDiagnosticsPanel.js')` dentro de `window.syncCenterOpenFirebaseDiagnostics` junto con `ensureCss('diagnostics')`. |
| **P2P Roster** | `js/modules/features/p2p/P2PRosterUI.js` | `48.5 KiB` / `931` | `js/app.js:231` (`registerP2PRosterGlobals`) | `4B`: registrar stubs globales en arranque (`openP2PRosterTransfer`, `closeP2PRosterTransfer`) que carguen el módulo vía `import()` literal; extraer o mantener liviano el indicador de encabezado si `Header` lo requiere sin la UI completa + QR. |
| **Duplicados / Obras repetidas** | `DuplicatesScreenBoot.js`, `ProjectDuplicatesScreenBoot.js`, `DuplicatesScreen.js` | `30.6 KiB`+ | `js/app.js:412` (`import './modules/ui/DuplicatesScreenBoot.js'`), `ProjectsUI.js:22` | `4B`: sustituir side-effect import en `js/app.js` por wrappers `window.startMaintenanceWizard` / `window.openProjectDuplicatesScreen` con `import()`. Preservar compatibilidad con `Run3DirectCss.test.js`. |
| **Reconciliación** | `js/modules/features/projects/ProjectReconciliationUI.js` | `159.1 KiB` / `2,902` | `js/app.js:233`, `ProjectsUI.js:16`, `SettingsDataTab.js:9`, **`PettyCashUI.js:3`** | `4B`: extraer las funciones ligeras (`getProjectReconciliationSnapshot`, `refreshProjectReconciliationSnapshot`, `renderProjectReconciliationBanner`, `renderProjectReconciliationSettingsAction` y registro de stubs `window.openProjectReconciliation` / `openImportReconciliation`) a un módulo liviano sin el modal, o convertir `ProjectReconciliationUI.js` en fachada ligera que re-exporte esas piezas y cargue vía `import('./ProjectReconciliationModal.js')` la UI pesada al abrirse. Esto preserva imports de `ProjectReconciliationAppWiringR07.test.js` y saca ~140+ KiB de boot y de `PettyCashUI`. |
| **Analítica / Reportes** | `js/modules/features/analytics/AnalyticsUI.js` | `125.1 KiB` / `2,455` | `js/app.js:211` (`AnalyticsUI.init`, `window.AnalyticsUI`, `ReportsTab`) | `4C`: proxy ligero `window.AnalyticsUI` + `ReportsTab()` diferido que guarda `moduleContext`, carga el módulo una sola vez con `import('./modules/features/analytics/AnalyticsUI.js')`, ejecuta `init(ctx)` y dispara `render()`. Todos los handlers delegados (`AnalyticsUI.selectStartDate`, etc.) y `exportEmployeeReportExcel` siguen operando tras cargar. |
| **Nómina** | `js/modules/features/payroll/PayrollUI.js` | `281.9 KiB` / `5,768` | `js/app.js:212` (`PayrollUI.init`, `window.PayrollUI`, `PayrollTab`, `copyExportJSON`, `downloadExportJSON`, `exportPayrollPDF`, `sendToSplitX`) | `4C`: proxy ligero para `PayrollUI` (`init` almacena `ctx`, `PayrollTab` muestra estado de carga y dispara `import()` + `init(ctx)` + `render()`, y `copyExportJSON`/`downloadExportJSON`/`exportPayrollPDF`/`sendToSplitX` esperan la carga si no se había abierto). Importante: mantener `PayrollDomActions.js` cargado o acoplado al proxy/chunk sin errores en controles delegados. |
| **Préstamos (`LoansLedger`)** | `LoansLedger.js` (`160.1 KiB`) + `LoansController.js` (`44.3 KiB`) | `204.4 KiB` | `js/app.js:235` (vía `loans/index.js`), `js/app.js:78` (`selectLoansEmployee` para Voz), **`PayrollUI.js:10-11`** (`LoansLedger`, `migrateAllAdvances`) | `4C`: desacoplar funciones ligeras de arranque (`migrateAllAdvances` → módulo de backfill sin UI; `selectLoansEmployee` / stubs globales `window.*` → puente ligero sin `LoansLedger.js`) y en `PayrollUI.js` diferir `LoansLedger()` mediante `import('../loans/LoansLedger.js')` cuando `mode === 'ledger'` (evitando además arrastrar `LoansLedger` en cada apertura de generador/historial de nómina). Mantener intactos los exports de `loans/index.js` si tests los importan directo o ajustarlos limpiamente. |
| **Caja Chica (`PettyCash`)** | `PettyCashUI.js` (`185.0 KiB`), `PettyCashCamera.js` (`75.5 KiB`), `PettyCashCornerEditor.js` (`8.4 KiB`) | `268.9 KiB` | `js/app.js:218`, `PettyCashLazyDynamic415.test.js`, `PettyCashStraightenFlow.js:19` | `4C`: **`PettyCashUI` expone funciones de ciclo de sync/cobertura (`startPettyCashSync`, `activatePettyCashSync`, `stopPettyCashSync`, `getPettyCashCatalogState`, `getPettyCashBackupCoverage`) usadas al autenticar y en `docs/validation/FIREBASE_ACCOUNT_OBSERVATION_416.md` + `PettyCashLazyDynamic415.test.js`.** Separar la vista/acciones de pantalla + `createReceiptCamera` + `PettyCashStraightenFlow` / `openCornerEditor` en módulos diferidos cargados vía `import()` al abrir `PettyCashTab`, cámara o enderezado, conservando ligeros el coordinador de sync y `PettyCashDomActions`. |
| **Voz (`voice/`)** | `VoiceUI.js` (`81.8 KiB`), `VoiceSettingsUI.js` (`32.8 KiB`), `VoiceNameEnrollmentUI.js`, `VoicePettyCashUI.js` | `276.6 KiB` total | `js/app.js:69,71,72,219` (`BottomNav`, `window.openVoiceSettings`, `window.openVoiceAudioStorage`, `window.playVoiceLoanAudio`) | `4C`: reemplazar la instanciación síncrona de las 4 clases en `js/app.js:1286-1420` por un controlador puente ligero (`VoiceBootBridge` o `LazyVoiceController`): responde `isAvailable()` según `state.settings?.voiceMvpEnabled === true`, difiere `import('./VoiceRuntimeBundle.js')` cuando se activa `voiceMvpEnabled`, al hacer `warmUp` / abrir ajustes / abrir audios / abrir cámara voz, y preserva todos los contratos de `BottomNav.js` y `SettingsUI.js`. |

---

## 4. Suites de Prueba Existentes con Acoplamiento al Formato Pre-Split

Verificadas por inspección de `js/tests/`:
1. **`js/tests/BuildScript.test.js`** (`L70-80`, **Run 4A**): actualmente falla si `dist/js/app.js` contiene `from './...'` o `import('./...')`. Debe actualizarse (`Verde → Rojo → Verde`) para permitir `from './chunks/...'` / `import('./chunks/...')`, prohibir `./modules/` sin empaquetar y verificar que cada chunk en `dist/js/chunks/*.js` está en `dist/sw-precache-manifest.js`.
2. **`js/tests/MiniAttendanceWiringTests.test.js`** (`L51-53`, **Run 4B**): exige por regex `import { MiniAttendanceImportModal } from './modules/ui/modals/MiniAttendanceImportModal.js'` en `js/app.js`. Migrar en `Verde → Rojo → Verde` para aceptar el `import('./modules/ui/modals/MiniAttendanceImportModal.js')` dinámico y verificar que se pasa la configuración esperada al abrir el modal.
3. **`js/tests/ProjectReconciliationAppWiringR07.test.js`** (`L15-20`, **Run 4B**): verifica que `js/app.js` importa de `ProjectReconciliationUI.js` y llama `registerProjectReconciliationGlobals()`. Actualizar solo si el nombre del puente ligero cambia o conservar un re-export/módulo limpio validando registro y banner arriba del contenido principal.
4. **Tests que NO deben romperse (mantener compatibles o re-exportar sin arrastrar UI pesada):**
   - `ServiceWorkerPrecacheManifest.test.js` (modo desarrollo sigue listando módulos alcanzables por `import`/`import()` estáticos),
   - `Run3DirectCss.test.js` (sigue validando `ensureCss(...)` en entradas directas),
   - `PettyCashLazyDynamic415.test.js` (sigue importando `startPettyCashSync`, `activatePettyCashSync`, `registerPettyCashGlobals`, `getPettyCashCatalogState`, `getPettyCashBackupCoverage`),
   - `PayrollScopedLeaderFilter.test.js`, `TandaAGatesMatrix.test.js`, `Slice1BXssRegression.test.js`, `LoansScreenRenderCost.test.js` (importan directamente `PayrollUI.js` / `AnalyticsUI.js` / `LoansLedger.js` bajo Jest).

---

## 5. Medición TTI / Parse Móvil y Regla de Release (`v1.7.176`)

- **Benchmark reproducido en Chromium real (`4D`):** aprovechar el patrón de `scripts/check-loans-load-time.cjs` con `Emulation.setCPUThrottlingRate({ rate: 4 })` sobre `dist/` servido con `_headers`, comparando el baseline pre-split (`dist/js/app.js` `3,563 KB` vs `v1.7.175`) contra el resultado post-Run 4 (peso de `dist/js/app.js`, número y tamaño de chunks, solicitudes de arranque, tiempo de descarga/evaluación inicial y apertura bajo demanda en modo offline).
- **Nota de hooks locales y versión (`v1.7.176`):** mientras `origin/main` y `origin/pre-produccion` conserven entradas divergentes de `v1.7.170` hasta la promoción final de `pre-produccion` a `main`, los hooks `.githooks/pre-commit` y `.githooks/pre-push` comparan por omisión contra `origin/main`. Por ello, el agente de Run 4 deberá:
  1. Subir `APP_VERSION` de `1.7.175` a **`1.7.176`** en `js/modules/config/AppVersion.js` conservando íntegro `1.7.175` → `1.7.89` y regenerar `app-release.json` (`npm run build`).
  2. Mantener unificados `CACHE_VERSION` (`sw.js`) y `BUILD` (`js/modules/config/BuildInfo.js`) con timestamp AST4 (`YYYY.MMDD.HHMMSS`).
  3. Ejecutar todos los gates locales (`npm run lint:state`, `npm run sw:precache -- --check`, `npm test -- --silent`, `npm run build`, Chromium CI) y verificar explícitamente:
     `node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD`
     (igual que `.github/workflows/test.yml`), usando `--no-verify` en `commit`/`push` únicamente si el hook local falla por la colisión heredada en `origin/main`.
