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

## Resolución de la revisión del PR #474 · 2026-12-09

- Los totales semanales usan la misma selección de empleados que la tabla. Excluyen bajas lógicas, ausentes, huérfanos, otras obras y fechas externas al período. Una presencia de 0 horas cuenta como presencia. Los contadores diarios aplican los filtros de empleados y mantienen disponibles las opciones de estado.
- El guardado diferido conserva la fecha y obra de cada edición para agruparlas y drenarlas hacia Firestore. Deshacer usa el mismo alcance que la edición original. Si falla una escritura al reemplazar una entrada de la cola, se conserva la entrada pendiente anterior.
- La aceptación independiente pasó de 2/8 a 8/8. Se añadieron casos de filtro directo por puesto, contadores diarios y cambio de obra durante el guardado diferido. El banco de Chromium exige las 48 claves exactas tras recarga y comprueba doble clic, clics rápidos, cambio de fecha, desmarcar, deshacer y 0 horas. El laboratorio con Auth/Firestore locales verifica la sincronización granular desde un segundo cliente. El caso de cambio de fecha reprodujo una casilla con estado visual antiguo después de recargar y volver de la vista semanal. El parche sincroniza la propiedad checked de la casilla de asistencia con el estado de la fecha nueva y mantiene el nodo enfocado.
- El perfil de Chromium mostró trabajo de pintura y composición durante el scroll. La tabla semanal conserva el encabezado fijo y fija la columna de empleados cuando hay desplazamiento horizontal. Se redujeron las mutaciones redundantes del DOM y se agruparon las actualizaciones de totales semanales.
- La puerta de rendimiento es optativa con RUN05_STRICT_PERF=1. Cada una de las tres rondas usa un contexto nuevo de Chromium, 140 empleados, CPU 4× y 24 activaciones por vista. La colisión histórica de 1.7.170 con main sigue en el alcance del PR separado que antecede a la promoción.

| Vista | Ronda | Scroll p50 | Scroll p95 | Clic p95 | Distancia |
| --- | ---: | ---: | ---: | ---: | ---: |
| Diaria | 1 | 33,4 ms | 50,1 ms | 7,8 ms | 2.922 px |
| Diaria | 2 | 33,4 ms | 50,1 ms | 7,2 ms | 2.922 px |
| Diaria | 3 | 33,3 ms | 50,0 ms | 6,6 ms | 2.922 px |
| Semanal | 1 | 16,7 ms | 16,8 ms | 10,0 ms | 2.800 px |
| Semanal | 2 | 16,7 ms | 16,8 ms | 6,9 ms | 2.800 px |
| Semanal | 3 | 16,7 ms | 16,8 ms | 8,5 ms | 2.800 px |

La puerta estricta falla en las tres rondas diarias frente al tope de 17,5 ms por cuadro. La vista semanal y los manejadores superan sus respectivas metas. En pruebas de diagnóstico previas, la vista diaria llegó a 49,9 ms de mediana y la semanal a 50,1 ms en p95. Desactivar temporalmente las sombras y el desenfoque, cambiar el anclaje de scroll y quitar content-visibility tampoco llevó la vista diaria al objetivo. Estos experimentos no se incorporaron.

Chromium confirmó las 48 marcas únicas sin extras tras recarga y los tres registros del escenario rápido. axe-core pasó las 14 combinaciones con cero infracciones y desbordamientos. La segunda ejecución de las comprobaciones Chromium del workflow dio 16/16 y el laboratorio Auth/Firestore pasó 13/13. El manifiesto de release pasa tanto para el HEAD publicado como para la versión de trabajo preparada en un índice temporal, con origin/pre-produccion en 4149dd21 y versión 1.7.178.

La última ejecución de Jest pasó 796 suites y 8.200 pruebas, incluida Run4CodeSplitting. También pasaron lint:state (319 escrituras frente a 336 del baseline), el precache y la compilación.

## S6 — lista diaria con scroll independiente (candidato local, 10 dic 2026)

Base de evaluación: bac24523 (#477, LRU y guard de render). En escritorio desde 1024px y viewport de al menos 600px, la lista usa un alto máximo relativo al viewport y encabezado, con desplazamiento vertical independiente; la página mantiene disponibles el resumen y los filtros. En móvil conserva desplazamiento de página. El minimapa se sitúa en el espacio entre lista y detalle. El botón Ir arriba es nativo, restaura ambos offsets, respeta reducción de movimiento y devuelve foco a la lista cuando se activa desde teclado. La lista es una región etiquetada y enfocada por teclado.

140 empleados, CPU4×, 1440×844, 24 marcas y gesto 2800px. Se alinea la lista al viewport antes del gesto. Tres rondas independientes por modo en el diagnóstico de tarjetas (alternando modos sobre la misma sesión).

| Modo | p50 ms por cuadro, tres rondas | FPS efectivos (rango) |
| --- | --- | --- |
| Normal 1 columna | 16,7 / 16,7 / 16,7 | 50,6–51,7 |
| Normal 2 columnas | 16,7 / 16,7 / 16,7 | 46,4–49,6 |
| Reducida 1 columna | 16,7 / 16,7 / 16,7 | 43,0–45,0 |
| Reducida 2 columnas | 33,3 / 16,7 / 33,3 | 32,9–43,0 |

El p50 de la configuración predeterminada alcanzó 16,7 ms y se verificaron las 48 marcas exactas y los tres casos de interacción rápida. El modo compacto de dos columnas aún no cumple consistentemente. El ajuste final del minimapa se valida en la ronda posterior. La prueba de teclado espera el final del desplazamiento nativo de End antes de activar Ir arriba. Se comprobó el retorno al principio y axe-core sin violaciones ni desbordamientos en 14 combinaciones. Jest 797 suites, 8210 pruebas, lint y build/precache en verde.

Este candidato no es una aprobación de merge. Falta validación completa de desplazamiento táctil, restauración de posición y cambio de obra en el nuevo contenedor, evaluación de listas grandes, y decidir S8/S9 después de integrar las reparaciones #476 y #477. Las métricas de tarjeta de la ronda inicial se conservaron en /tmp/sa-run05-s6-modes/results.jsonl en A2.

Ronda de carga elevada (560 empleados, dos columnas, tres repeticiones por modo, alturas naturales):

- desktop-relaxed-2: p50 [33.3, 66.7, 33.4] ms; FPS efectivos [29.9, 12.5, 21.6]; p95 [66.7, 183.4, 83.4] ms.
- desktop-compact-2: p50 [66.7, 50.1, 66.6] ms; FPS efectivos [16.4, 19.0, 17.8]; p95 [83.4, 66.7, 83.4] ms.

Se conservaron 24 marcas y 560 filas, gesto 2800px, sin pageerrors. El scroll independiente por sí solo no alcanza el objetivo a esta carga. El benchmark general final (140) terminó con exit 0, 48 marcas exactas, navegación de teclado y 14 escenarios axe sin violaciones. La primera ronda de esa ejecución antecedió al ajuste del minimapa; las dos rondas restantes y la auditoría lo incluyen. No se declara S6 completamente cerrado.

## S8 — caché de métricas diarias (candidato local, 10 dic 2026)

Base: 1de36f79 (#479). Se memoriza únicamente el cálculo puro de métricas de tarjeta normal; no se cambia el diseño, la persistencia, los totales semanales ni el modo compacto. La clave contempla obra, período, hoy, calendario, datos del empleado y registros del rango, incluido el texto visible de la nota seleccionada. El caché se limita a 2048 empleados en un único contexto, se invalida al sustituir el mapa de asistencia e ignora toques LRU sin influencia en el cálculo. No depende de marcas temporales para detectar ediciones.

Chromium CPU 4×, 1440×844, fixture IndexedDB de 140/560 empleados, 24 marcas, nueve invocaciones de DayView en modo normal tras calentamiento. Se ejecutan base y candidato por separado, secuencialmente, sin instrumentar el código de producción. La salida HTML es estable dentro de cada ejecución y de igual longitud entre ramas; no hubo errores de página.

| Empleados | Base p50 | S8 p50 | Reducción |
| --- | --- | --- | --- |
| 140 | 108,9 ms | 79,5 ms | 27,0 % |
| 560 | 441,2 ms | 331,6 ms | 24,8 % |

Datos brutos en A2: /tmp/run05-s8-bench3.log; conductor /tmp/run05-s8-compare.cjs. Esta prueba mide generación HTML de DayView, no latencia extremo a extremo ni FPS. El resultado no resuelve por sí solo el objetivo de desplazamiento en dos columnas ni la carga inicial; S9 permanece pendiente. Tres pruebas focalizadas verifican coincidencia con el cálculo original tras mutaciones sin timestamp, hits sin cambios relevantes y cambio de obra/mapa de asistencia.

Validaciones S8: Jest 798 suites/8213 pruebas, Run4CodeSplitting, lint sin deuda nueva (319/336), precache y build aprobados; manifiesto del HEAD base 1.7.181 aprobado (no equivale a validar un commit S8). Guard Chromium de reposo 5/5. Primera ejecución integral: p50 diario 16,7 ms en tres rondas; 48 marcas persistidas exactamente, pero timeout en espera posterior a eliminar (línea 165), por lo que no se declara integralmente aprobada. Reproducción focalizada separada S8: 48/48 y 3/3 deshacer, sin errores. Base S6 en la misma reproducción focalizada perdió una marca de 48 tras recargar 500 ms después de la acción; este resultado aislado requiere investigar persistencia antes del paint/recarga y no permite atribuir un fallo a S8. axe-core separado 14 escenarios, cero infracciones/desbordamientos. Logs: /tmp/run05-s8-{full,chromium,idle,axe,rapid}.log.

Día del Juicio autorizado: dos jueces independientes GPT-6 Luna (modelo flash no disponible). Juez 1 PASS estático de coherencia/invalidez; juez 2 BLOCK del cierre integral por timeout de borrado, sin atribución probada a S8. Su hipótesis sobre tombstones con present:true no explica por sí sola la reproducción: el escritor local asigna explícitamente present:false. Se conserva el hallazgo defensivo para investigar registros inconsistentes sin ampliar S8. Segunda ejecución integral sin cambios de código: exit 0, 48/48, 3/3 deshacer, scroll/teclado y axe 14/14. El fallo anterior no se oculta; los dos intentos se conservan en /tmp/run05-s8-chromium*.log. S8 se mantiene candidato de revisión, no apto para merge consolidado hasta cerrar S9, las regresiones intermitentes y la matriz completa del workflow.

Reproducción adicional con selector de eliminación restringido a emp-139 y fecha exacta, y 2,5 s de drenaje antes de recarga: tanto S8 como S6 aprobaron 48/48 y 3/3 sin errores. Se observaron el menú y el botón de la fecha correctos en ambos. La ausencia de fallo bajo estas condiciones no confirma la causa del caso intermitente ni la seguridad de una recarga a 500 ms; no se modificó el guion productivo para ocultar fallos. Evidencia: /tmp/run05-s8-targeted.log.

## S9 — virtualización adaptativa (candidato local, 11 dic 2026)

Base: 4a6ff424 (PR #487, CI y Cloudflare PASS). Ventana explícita solo escritorio dos columnas >= 240 empleados filtrados y soporte de CSS attr() tipado + ResizeObserver. El umbral es provisional. El modo completo, Tab, navegación por voz y fallback móvil preservan acceso a todas las fichas. No se cambian datos, acciones masivas ni filtros por cantidad de nodos montados. Se miden pares por altura real y se reutilizan nodos por ID. El foco de puntero pasa a la región estable cuando la tarjeta se desmonta; el foco de teclado conserva acceso mediante lista completa.

Chromium CPU 4×, 1440x844, 560 empleados sintéticos, gesto 2800 px, tres repeticiones por modo. Comparación S8 contra prototipo S9 y candidato con estimación ajustada; FPS efectivos medianos, no FPS sostenidos de 60.

| Modo | S8 | S9 inicial | S9 candidato | Tarjetas máximas |
| --- | ---: | ---: | ---: | ---: |
| Normal 2 col. | 27,0 | 49,5 | 45,7 | 46 de 560 |
| Reducida 2 col. | 20,0 | 48,0 | 46,7 | 54 de 560 |

S9 candidato: p50 de cuadro 16,7 ms en las seis rondas, p95 33,3–50,1 ms. Un muestreo de visibilidad sin tarjeta en el punto de prueba apareció en dos recorridos de cada modo tras reiniciar offset; aún no se ha explicado, no se declara cero cuadros vacíos. Se alcanza el último empleado, cuya marca persiste tras recarga; altura normal total 36394px, igual a S8 con este fixture. Los datos brutos están en /tmp/run05-s9-{compare,final}.log. La prueba reproducible scripts/check-run05-virtual.cjs pasa puntero/scroll, búsqueda de ficha no montada, filtro presente, axe de región virtual, lista completa, Tab, fallback móvil y recarga. Jest 799 suites/8216 pruebas, incluye Run4CodeSplitting; build, precache y lint aprobados. No se autoriza merge con rendimiento, persistencia inmediata y revisión independiente pendientes.

Ronda final posterior: salto brusco rellena inmediatamente y la captura se inicia tras estabilizar el offset. S9 normal 47,8 FPS y compacta 49,6 FPS (mediana de 3 recorridos cada una), 0 muestras sin tarjeta, p50 16,7 ms y p95 33,4 ms en las seis rondas; máx. 46/54 tarjetas. Se repiten 48/48 y deshacer 3/3 en el guion original de 140 empleados, 14/14 axe sin infracciones/desbordamientos y 16/16 comprobaciones adicionales de Chromium del workflow. El nuevo guion permanente pasa voz fuera de ventana, puntero, filtros, lista completa, teclado, móvil, recarga y marcado masivo de los 560 empleados con menos de 100 tarjetas montadas. Se incorpora al workflow. La comparación inicial S8 no sincronizaba el primer cuadro igual que la última ronda; los FPS se deben interpretar como evidencia de orden de magnitud, no una comparación perfectamente controlada. La meta de 60 FPS efectivos sostenidos no se logra.

Latencia de acciones, 560 empleados, compacta 2 columnas, CPU 4×, tres repeticiones por rama; desde la acción hasta DOM esperado y dos rAF adicionales (incluye debounce 300 ms al buscar). S8 → S9, mediana ms: buscar ficha 888,3 → 745,4 (-16,1%); limpiar búsqueda 1677,5 → 1352,1 (-19,4%); filtrar presentes (fixture inicial sin marcas) 630,5 → 566,2 (-10,2%); limpiar filtro 1354 → 1011,4 (-25,3%). No hay pageerrors. El guion de latencia de fecha expiró en ambas ramas; no se declara mejora ni regresión con esta evidencia. Logs /tmp/run05-s9-latency-filter.log y /tmp/run05-s9-latency.log. Segunda suite completa tras los últimos cambios: 799/8216 PASS; build, precache y lint sin deuda nueva. Manifiesto HEAD base 1.7.182 PASS; falta preparar y verificar release S9 tras autorización del commit. Revisión independiente pendiente de autorización explícita.

### Día del Juicio S9 — 11 dic 2026

Dos jueces independientes GPT-6 Luna autorizados. Integridad PASS: conjunto filtrado completo, identidad de filas, invalidación de medidas por contexto, persistencia original y voz fuera de ventana; observación menor: aria-pressed del botón de lista completa junto al nombre de acción alternante puede confundir. UI BLOCK: factory createAttendanceVirtualList (AttendanceVirtualList.js:37–246) supera el límite explícito de 60 líneas; extraer métodos/estado sin alterar lógica y repetir pruebas. Evidencia de accesibilidad específica S9 limitada a región virtual 1440 px: ampliar a lista completa, 320/390 y texto 200%, aunque guion original ya pasa 14/14. No se detectaron defectos reproducibles de geometría, foco ni scroll en revisión de código. Veredicto consolidado: BLOCK de cierre/merge hasta refactor y ampliación de pruebas. Sin commit ni push.

### Resolución del juicio S9

Se sustituyó la fábrica de 210 líneas por una clase con constructor y métodos acotados, manteniendo las mismas operaciones y callbacks enlazados; fábrica pública de 3 líneas. AST Babel confirma máximo 32 líneas de función en AttendanceVirtualList.js y 35 en el guion Chromium. El botón usa nombre de acción alternante y aria-controls=day-view-list, sin aria-pressed ambiguo. El guion CI específico audita 8 escenarios axe-core WCAG A/AA 2.0/2.1/2.2 con fixture completo de 560 fichas: virtual 1440 px (100/200%), completa 1440/320/390 px (100/200%). Resultado 8/8 cero violaciones y desbordamientos, estado y etiqueta del botón comprobados explícitamente. Puntero, filtros, voz, teclado, fallback móvil, recarga y bulk 560/560 PASS, errores JS []. Log /tmp/s9-judgment-chromium.log, exit 0. No se repite juicio sin autorización; no hay commit ni push.

Regresión después de resolver los tres hallazgos: Jest 799 suites/8216 pruebas PASS; Run4CodeSplitting PASS; lint de estado 319/336 sin deuda nueva, precache y build PASS. No se midió un nuevo benchmark de FPS en esta ronda: la estrategia de virtualización no cambió y el guion funcional completo aprobó. El umbral provisional y la latencia de cambio de fecha siguen como límites documentados.

### Segundo Día del Juicio S9 — 11 dic 2026

Dos jueces GPT-6 Luna independientes autorizados, alcance puntual, solo lectura. Integridad PASS: factory acotada, acciones/identidad/scope/persistencia/callbacks sin regresión concreta; lista nombrada y botón de acción con aria-controls. UI PASS: AST confirma máximo 32 líneas; 8/8 escenarios AXE_S9 sin violaciones ni overflow; protección de foco y fallback conservados. Se aclaró la semántica del botón: nombre de acción dinámico, no toggle de nombre fijo; aria-pressed no corresponde a este patrón. Ambos jueces confirman cierre de los tres hallazgos. Evidencia de pruebas existía antes del rejuicio; no ejecutaron benchmarks ni pruebas pesadas. Consolidado PASS de los hallazgos, no equivale a merge autorizado ni a 60 FPS sostenidos. Persisten umbral provisional, latencia de fecha no concluyente y necesidad de valida release del commit. Sin commit ni push.
