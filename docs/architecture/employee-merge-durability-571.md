# #571 — Fusión local durable de fichas: diagnóstico, no activación

## Resumen para decidir

SA ya comprueba el guardado de las fusiones recibidas en #548 y #549. Sin embargo, una marca de fusión se guarda en localStorage antes de que la copia definitiva esté confirmada en IndexedDB. Al recargar, SA usa esa marca para ocultar la copia anterior. La fusión manual también puede considerar suficiente un respaldo secundario y permitir la retirada del original, aunque la copia principal siga sin guardar el préstamo.

En una prueba **aislada y ficticia** (RD$123 de préstamo, RD$20 de abono, 8 horas de asistencia) se reprodujeron seis escenarios inseguros y tres controles seguros. No se ha comprobado una pérdida en producción. El objetivo de este PR es conservar la evidencia reproducible; **no cambia el funcionamiento, datos, versión, esquema ni Firebase**.

Base de primera reproducción: main merge SHA 482a7188653287dab4e2ed9e51c56f9800197395 (SA 1.7.260; árbol 826d4759b45c053f837f96cabd03a046949a10ae). Candidato final con D.6 probado sobre main e60f1fa7701c10984d6df5d53184d55d21d93d03; la base solo cambió los dos sellos de build. Revisión independiente final sobre árbol 97565e359e7bfcbd13ac2cc2e0aed8175c3a74c0: ambos jueces reprodujeron 6/9 inseguros, 3/9 controles y 4/4 límites. Este párrafo es aclaración documental posterior a esa revisión. #570 ya integrado; #548 y #549 protegen otras rutas financieras y de guardado. La incompatibilidad de #513 se trata separadamente.

## Reproducciones en Chromium nativo

La prueba usa los módulos reales de SA, IndexedDB real, localStorage, una carga real con loadApplicationData() y dos pestañas de un contexto aislado. Se sustituye únicamente el adaptador externo de Firebase y las solicitudes de las páginas de prueba se interceptan y se bloquean si su origen no coincide con el loopback efímero del arnés. El HTML requiere el origen y nonce del runner antes de importar la app; el servidor limita JavaScript mediante ruta real y cookie temporal. Los archivos están dentro de scripts/ (excluido de dist por el build). La interrupción se modela deteniendo saveState() antes del commit o lanzando fallos controlados de almacenamiento; no se simula una avería física de disco. Los contextos son nuevos por escenario.

La ficha de origen tiene el único préstamo con el abono y la jornada. Contrato mínimo: tras la recarga, debe existir exactamente una copia visible del préstamo RD$123, un abono RD$20, saldo RD$103, mismos IDs del préstamo/abono y una sola jornada de 8 h activa ligadas a esa ficha; no se admite una intención de retirada del origen sin prueba de que el maestro contiene su préstamo. No certifica aún todas las identidades, cantidades e intenciones de transferencia de B1/B2. Las pruebas positivas verifican maestros durables y el tratamiento de fallos recibidos.

| ID | Situación reproducida | Origen IDB | Maestro IDB | Respaldo secundario | Al recargar | Dictamen |
|---|---|---|---|---|---|---|
| D.1 | Fusión manual, guardado retenido; segunda pestaña y cierre | Préstamo conservado | Falta | No | Oculto en ambas pestañas | 🔴 Rojo |
| D.2 | Fusión recibida, guardado real retenido antes de confirmar persistencia; segunda pestaña | Conservado | Falta | No | Oculto en ambas | 🔴 Rojo |
| D.3 | Falla IDB, respaldo secundario exitoso | Retirado | Falta | Sí, conserva copia | No visible; petición manual no falla | 🔴 Rojo |
| D.4 | Fallan IDB y respaldo secundario (cuota simulada) | Conservado | Falta | No | Oculto; petición manual sí falla | 🔴 Rojo |
| D.5 | Retirada directa mientras el guardado sigue retenido | Retirado | Falta | No | No visible | 🔴 Rojo |
| D.6 | Fusión exitosa con dueño ficticio A; borrado local real; dueño B con mismos IDs de ficha y préstamo nuevo | Origen B conservado | Falta | No | Marcador A sobrevive al wipe y oculta B | 🔴 Rojo |
| C.1 | Fusión manual guardada | Retirado | Préstamo guardado | No | Préstamo y 8 h visibles | 🟢 Verde |
| C.2 | Fusión recibida guardada | Retirado | Guardado | No | Préstamo y 8 h visibles | 🟢 Verde |
| C.3 | Fusión recibida, guardado falla de forma controlada | Conservado | Falta, correctamente | No | Origen con préstamo y 8 h visible | 🟢 Verde |

En D.1, D.3, D.4 y D.5 existe una entrada delete en la cola local; **no** se drenó hacia Firebase. Es evidencia de que la intención de retirada puede quedar independiente del guardado principal, no una prueba de pérdida remota. D.3 no es una desaparición absoluta: la copia secundaria sigue accesible mediante recuperación explícita; el arranque normal prefiere IndexedDB. D.6 comprueba antes de sembrar B que el propietario y las filas de empleados/cola anteriores están vacíos; se verifica una identidad de préstamo nueva. Usa claimLocalOwnership con dos UID ficticios y wipeAllLocalTraces real, sin autenticación ni servidor remoto. D.5 demuestra ausencia en ambas fuentes de almacenamiento examinadas cuando se invoca la retirada sin esperar el guardado. No afirma que el temporizador o el entorno de un usuario real siempre produzcan esa secuencia.

### Ejecutar

Desde la raíz del repositorio, con dependencias de desarrollo instaladas y Chromium disponible:

    CHROMIUM_PATH=/ruta/a/chromium node scripts/qa/employee-merge-durability/run.cjs > /tmp/sa-571-report.json
    CHROMIUM_PATH=/ruta/a/chromium node scripts/qa/employee-merge-durability/run.cjs --require-safe

El modo informe imprime JSON y sale 0 si el arnés y los controles se ejecutan; **no es un resultado verde del producto**. El modo estricto sale 1 al encontrar casos inseguros; sale 2 por error del arnés. Controles positivos fallidos se reportan como error de prueba. En main de referencia: 3/9 seguros, 6/9 inseguros. El arnés comprueba también cuatro controles de frontera (fixture sin nonce, JS sin cookie, intento de leer .git y HTML crudo fuera de su origen). No se incorpora el rojo a la suite Jest ordinaria ni se desactiva ninguna protección de CI.

## Inventario de rutas (base exacta)

| Ruta | Qué ocurre | Riesgo/barrera |
|---|---|---|
| EmployeeDuplicateService.js, mergeDuplicateEmployees | Fusiona estado en RAM, registra relación, encola retirada y añade identificador a lista de purga | El registro y la intención pueden vivir antes del guardado |
| EmployeeDuplicateService.js, persistDuplicateResolution | Llama saveApplicationData(requireLocalSuccess) y luego purga | Resultado local incluye respaldo secundario; no prueba maestro durable |
| EmployeeDuplicateService.js, purgeMergedEmployeesFromLocalStore | Retira si la ficha no está en RAM y pertenece a pendientes; la ruta recibida tiene comprobaciones adicionales | La ausencia de RAM no demuestra presencia de la copia definitiva |
| EmployeeDuplicateService.js, absorbIncomingMergeMarkers y persistIncomingDuplicateResolution | Valida el plan, escribe registro, absorbe y luego confirma maestro en IndexedDB; si falla de forma controlada revierte registro | Cierre abrupto antes del segundo paso no ejecuta reversión |
| EmployeeMergeRegistry.js | Registro síncrono con comparación best-effort en localStorage | No existe transacción compartida con IndexedDB ni CAS entre pestañas |
| LocalWipeService.js, wipeAllLocalTraces | Limpia dueño y datos, pero la clave de fusiones no está incluida en las trazas locales | D.6; revisar también wipeMainLocalTraces, adopción/reemplazo y mismo UID con distinta revisión; app.js 8586/8591 utiliza wipeAllLocalTraces y claimLocalOwnership en cambio de dueño, DataOps.js 86 llama wipeMainLocalTraces |
| PersistenceService.js, mergeEmployees | Remapea jornadas, datos de nómina y roster en RAM; dispara guardado inmediato por fechas como fire-and-forget | El llamador puede continuar mientras el guardado está en vuelo |
| PersistenceService.js, _persistLocalState | Tras fallo de IDB intenta dataService.saveAll y devuelve éxito si esa copia se guardó (salvo guardas especiales) | No es prueba de commit en IDB; D.3 |
| PersistenceService.js, loadApplicationData | Carga IndexedDB y aplica withoutMergedAway a las fichas antes de inflarlas | Un marcador sin maestro verificado oculta el único origen |
| EmployeeModal.js (545) | Conflicto de número: programa purga 2 s después de fusionar | La espera fija no confirma commit; reproducimos la llamada directa, no el gesto completo |
| MaintenanceUI.js (254/938/1329) / ProjectReconciliationUI.js / ConflictPlanner.js / DuplicatesScreenBoot.js | Distintas entradas hacia fusión, guardado y/o retirada | Deben usar un único contrato; pendiente prueba integral de cada pantalla |
| MainSyncStore.js | Cola de retirada independiente de entidad/actividad | #570 hace indivisible la consolidación de entradas, no la operación de negocio que crea las entradas |

## Alternativas y entregables siguientes

| Alternativa | Costo | Beneficio | Límite |
|---|---|---|---|
| A. Verificar guardado real del maestro y asistencia antes de cualquier retirada, inhibir el marcador ambiguo al arrancar y reservar la cola de retirada hasta confirmación | Medio | Muy alto: reduce las vías destructivas D.3–D.5 y oculta menos información | No basta para una transacción conjunta; debe evitar doble cobro por duplicados que se mantengan visibles |
| B. Protocolo local durable en una transacción IndexedDB (ficha, asistencia, registro y pendientes), con identidad de dataset, revisiones y recuperación antes de render | Alto | Muy alto: aborda las ventanas D.1–D.6 sin depender de un temporizador ni de localStorage | Requiere estudiar rutas que escriben simultáneamente, observadores y compatibilidad con clientes anteriores |
| C. Solo esperar más tiempo o reintentar | Bajo | Bajo | Sigue sin prueba del guardado; no recomendado |

**Recomendación:** no esperar por el ahorro de espacio. Primero aislar el riesgo destructivo con un guard estricto que no considere el respaldo secundario como prueba de commit y no permita retirar una copia sin verificar su destino. Después completar el protocolo durable, preferiblemente aprovechando una transacción sobre stores existentes de V23 si el análisis demuestra que puede hacerse sin afectar backups, reemplazos y versiones anteriores. No abrir una transacción mientras espera red; la intención de sincronización debe confirmar localmente de forma coherente con el cambio. Considerar un registro durable con identidad de cuenta/obra, versión de datos, operación estable y comprobación de componentes; no certificar por timestamp aislado.

Antes de corregir: ampliar el arnés para fallos después de cada etapa (*antes, durante, después de commit, antes/después de publicar marca, ACK y reentrega*), registros históricos fuera del mes cargado, colisiones de jornada, cambios de cuenta, restauración de datos y dos pestañas editando simultáneamente. Medir las consecuencias de los estados heredados, diferenciando prueba y especulación. La medición del filtro raw pre-boot es diagnóstica; si la futura recuperación ocurre al iniciar, la prueba mínima se decide por la carga real y la evidencia durable, no por un filtro previo. En una marca antigua ambigua **no** resucitar silenciosamente duplicados ni eliminarlos; mantener evidencia, bloquear solo decisiones financieras afectadas y ofrecer revisión. No introducir una migración V24 ni compactación #565 sin justificación y plan de compatibilidad.

Las correcciones podrán salir como PR B1 (protecciones inmediatas) y B2 (transacción/recuperación) si cada uno tiene un contrato de seguridad propio. P.2 UX, #567 y #527 permanecen separados. Vinculado con #463, #481, #484, #570, #548 y #549.
