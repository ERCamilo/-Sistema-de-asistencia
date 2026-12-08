# Run 4 — Bitácora: Code-Splitting en `build.cjs` y Carga Diferida `import()` (`#427`)

> **Estado actual:** 🚧 **Implementado y verificado localmente sobre rama `feat/auditoria-ui-run-04`** (base `v1.7.175` @ `c557518a`, Sync PR [#459](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/459) → `pre-produccion`).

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

## Comparativa antes y después

| Métrica | Antes (`v1.7.175`) | Después (`v1.7.176`) | Delta |
|---|---:|---:|---:|
| Peso de `dist/js/app.js` | 3,648,582 B | 1,034,283 B | -71.7% |
| Grafo estático de arranque, incluidos los compartidos | 3,648,582 B | 2,388,532 B | -34.5% |
| Cantidad de chunks emitidos | 0 | 83 | +83 |
| Peso combinado de `dist/js/chunks/*.js` | 0 B | 2,649,059 B | +2,649,059 B |
| Peso total de entrada y chunks | 3,648,582 B | 3,683,342 B | +1.0% |
| `import()` literales en `js/app.js` | 0 | 3 | +3 |
| Activos precacheados en `dist/` | 28 | 111 | +83 |
| Parseo y compilación V8 en el hilo principal | 554.7 ms | 134.3 ms | -75.8% |
| Evaluación de scripts y módulos en el hilo principal | 877.0 ms | 268.2 ms | -69.4% |
| Parseo V8 acumulado en hilos de fondo | 229.8 ms | 834.7 ms | +263.2% |
| Tiempo hasta Asistencia operativa | 1,884.3 ms | 1,467.9 ms | -22.1% |

Se ejecutaron cinco arranques fríos por versión en Chromium 153.0.8010.36, viewport móvil de 390 × 844, CPU 4× vía CDP y archivos servidos con las cabeceras reales de `_headers`. Se reporta la mediana. El tiempo hasta Asistencia operativa se mide desde la navegación hasta que aparece su contenido, está disponible la acción de navegación y pasan dos frames. El tiempo acumulado en hilos de fondo puede incluir trabajo en paralelo. Las mediciones corresponden al entorno local de prueba.

## Registro de ejecución y hallazgos

- **4A** (`REQ-R4A-01` a `REQ-R4A-03`). El build mantiene `js/app.js` y reporta cantidad y tamaño de chunks. El manifiesto recoge el 100% de los 83 chunks, incluidos los compartidos y transitivos, y excluye mapas. El contrato de build pasó de verde a rojo al exigir chunks y regresó a verde con la nueva configuración.
- **4B** (`REQ-R4B-01` a `REQ-R4B-03`). `LazyModule` deduplica cargas, limpia los fallos y anuncia el estado de carga de forma accesible. Mini, Diagnóstico, Transferencias, Duplicados y el modal de Reconciliación se cargan al abrirse. El indicador P2P y el estado de Reconciliación siguen disponibles al arrancar. Las suites acopladas conservaron sus comprobaciones de apertura e integración.
- **4C** (`REQ-R4C-01` a `REQ-R4C-04`). Reportes, Nómina, Préstamos, la pantalla de Caja Chica, cámara, editor de esquinas y Voz se cargan bajo demanda. Se conservaron los puntos de entrada, la migración de adelantos y las funciones de sincronización y cobertura. Soltar el botón antes de que cargue Voz cancela la grabación pendiente.
- **4D** (`REQ-R4D-01` a `REQ-R4D-03`). Se guardaron las mediciones y se añadió la prueba que inspecciona los mapas de código y el grafo estático completo de arranque. Las suites aprobaron 795 archivos y 8,189 pruebas. Chromium aprobó las 16 comprobaciones del workflow y la prueba adicional de Diagnóstico Firebase. El entorno de A2 usa Chrome de la caché de Puppeteer. Build, precache, funciones modificadas de hasta 60 líneas y guard de estado (332/336) en verde.

En `dist/` recién instalado, los 83 chunks estaban en Cache Storage antes de abrir las funciones diferidas. Con la red cortada, Nómina, Préstamos, Reportes, Diagnóstico y Voz cargaron sus chunks desde el Service Worker con HTTP 200. Se registraron cero errores de página, cero violaciones CSP de scripts y fuentes, y cero solicitudes externas durante la navegación offline. El arranque en línea conserva las cuatro solicitudes existentes al SDK de Firebase en `www.gstatic.com`. La comprobación adicional del panel Diagnóstico ejecutó su fixture sin solicitudes externas.

El release `v1.7.176` se verificó contra el commit `7c42dc63` y la base `origin/pre-produccion` tras integrar #459. El candidato se publicó para revisión en el [PR #460](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/460).

## Día del Juicio

Dos jueces GPT Luna revisaron el Run en paralelo con autorización del usuario. La primera ronda dejó pendiente la comprobación contra el commit y detectó una cobertura incompleta de los métodos de Nómina que pueden invocarse antes de que cargue el módulo. Se amplió la lista permitida y se añadió una prueba que llama a Nómina antes de cargar y desde una referencia conservada. Tras cargar, la interfaz usa el módulo real.

Una prueba independiente en Chromium simuló un 503 al solicitar el chunk de Nómina. El navegador retuvo el fallo y el reintento no volvió a solicitar el archivo. Para estos errores, la interfaz ofrece «Recargar y reintentar» y recupera la vista registrada en el historial. La misma prueba pasó con dos solicitudes, Nómina visible y cero errores de página.

El comprobador de controles de Nómina perdió una referencia DOM durante un repintado. Ahora localiza el control al momento de hacer el clic, con las mismas comprobaciones de geometría, interacción y accesibilidad. La repetición aislada aprobó.

Los dos jueces aprobaron el candidato pre-commit en la segunda ronda.

## Observaciones de la revisión independiente del PR #460

- El botón de reintento usa el estilo secundario del sistema y garantiza un área mínima de 44 × 44 px. En un fallo simulado de descarga del módulo Nómina, Chromium midió 22 px de alto antes del cambio y 50 px después en escritorio a 1440 px. En móvil a 320 px midió 44 px. El botón se activó con Enter en ambos anchos, recuperó la pantalla y no provocó desbordamiento horizontal.
- `PettyCashUI.js` aporta al arranque las funciones requeridas para activar la sincronización de Caja Chica y consultar la cobertura del respaldo. Pantalla, cámara y editor de esquinas se mantienen fuera del grafo inicial. El verificador volvió a comprobar los 18 módulos diferidos, 83 chunks y 111 activos precacheados.
- La corrección prepara el release `v1.7.177` con una entrada de changelog propia.
