# Bitácora del Run 5

| Fecha (Santo Domingo) | Hito | Evidencia |
| --- | --- | --- |
| 2026-12-08 | Base y rama preparadas | feat/auditoria-ui-run-05 desde origin/pre-produccion en 4149dd21. |
| 2026-12-08 | Decisión #5 aprobada | Retiro de la navegación clásica en Run 5 con migración automática. El PR #422 permanece en pausa. |
| 2026-12-08 | SDD inicial | openspec/changes/auditoria-ui-run-05. |

Coordinador #468, issues #428 y #429, índice #439. La implementación y las verificaciones se registran al completar cada bloque.

## Trazabilidad

| Requisito | Implementación | Comprobación |
| --- | --- | --- |
| REQ-5A | SidebarNav, Header, IconSystem, CSS del shell y BottomNav | BottomNavSelection y axe-core en el shell. |
| REQ-5A-MIG | AppState sanea objetos de ajustes al cargarlos o reponerlos | La suite de navegación comprueba datos antiguos. Chromium arranca desde IndexedDB con legacyNavigation activo y newBottomNav apagado. |
| REQ-5B | AttendanceDetailPanel, AttendanceUI y CSS de Asistencia | AttendancePeriodAndWeekHours, AttendanceUITests, regresión de escape y axe-core. |
| REQ-5C | Mutación compartida en app, DOMDiff, AttendanceCounters y cola de PersistenceService | Panel y totales por fecha, identidad de filas vecinas, checks diarios/semanales y recarga en Chromium. |
| REQ-5D | scripts/check-run05-attendance.cjs y workflow de pruebas existente | Invocar el script con CHROMIUM_PATH apuntando al binario local. El fixture usa 140 personas sintéticas y CDP a CPU 4×. La fase axe mide 320, 390 y 1440 px a 100 % y 200 % del tamaño de texto raíz. |
| REQ-5-GUARD | APP_VERSION 1.7.178, build y Service Worker sincronizados | Lint de estado, comprobación AST por función, precache, build y manifiesto de release. |

La comprobación del manifiesto contra HEAD en la rama recién creada informó v1.7.177 sin cambios de aplicación, que corresponde a la base. El manifiesto v1.7.178 se debe verificar contra el contenido preparado y repetir contra HEAD una vez autorizado el commit.

## Resultados de Chromium

El benchmark aislado usó Chromium real, 1440 px, CPU 4× y 140 empleados sintéticos. Cada vista recibió 24 activaciones. La latencia indicada abarca el manejador del clic, y el desplazamiento se midió con un gesto de Chromium y los intervalos de requestAnimationFrame.

| Vista | Check p50 | Check p95 | Check máximo | Intervalo de cuadro p50 | Intervalo de cuadro p95 | Desplazamiento |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Diaria | 4,7 ms | 10,9 ms | 11,0 ms | 33,4 ms | 66,7 ms | 2.922 px |
| Semanal | 8,3 ms | 10,9 ms | 13,8 ms | 33,3 ms | 49,9 ms | 2.800 px |

Las 48 marcas conservaron la identidad de una fila vecina y reaparecieron tras recargar desde IndexedDB. La latencia del manejador quedó debajo de 16 ms en ambas vistas. El desplazamiento rondó 30 FPS en la mediana con CPU 4× y queda por debajo de la aspiración de 60 FPS.

- Chromium del workflow: 16/16 checks verdes. Un primer intento del filtro de nómina falló con concurrencia y pasó aislado, en la base y en la ronda final.
- axe-core: cero violaciones en Shell y Asistencia diaria/semanal y cero desbordamientos a 320, 390 y 1440 px con tamaño de texto raíz al 100 % y 200 %. El editor «Horas del día» pasó también las dos escalas a 1440 px, activado por clic después de retirar el indicador de carga.
- Historial: el manifiesto preparado v1.7.178 pasa con base origin/pre-produccion. La comprobación del HEAD que contenga el release se completa tras el commit autorizado.

## Verificaciones de entrega

- Jest: 795 suites y 8.186 pruebas en verde, incluida Run4CodeSplitting.test.js.
- Lint de estado: 319 escrituras directas frente a 336 del baseline. Sin deuda nueva.
- Build, precache y verificación del catálogo preparado en verde. Las hojas de estilo intervenidas tienen cero transition: all, y AttendanceUI y el panel de detalle tienen cero atributos style.
- Se conservó todo el historial de la base. APP_VERSION es 1.7.178 y BUILD y CACHE_VERSION coinciden en 2026.1208.154146 (AST4). Los hooks se conservan íntegros.
- Día del Juicio autorizado y completado con dos jueces independientes GPT‑6 Luna en paralelo. Ambos revisaron el diff preparado contra 4149dd21 y emitieron PASS.
  - Asistencia: comprobó datos, deshacer, filtros, fechas, cambio de obra y persistencia tras paint.
  - Shell y release: comprobó migración de ajustes, navegación, accesibilidad y manifiesto.
- Commit, push y apertura del PR pendientes de confirmación individual.
