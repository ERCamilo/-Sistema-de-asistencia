# Firebase 360 — inventario de cierre, integración y reanudación (14/12/2026)

Estado de corte del trabajo de conservación #494 sobre #454, no una declaración de cierre de todo Firebase 360. Fuente de coordinación: issue #395; F02 #397 y su informe FIREBASE_PARTIAL_ENTITY_SYNC_397.md. Este archivo es un índice de pendientes: los issues enlazados siguen siendo la fuente de requisitos y decisiones; no duplicar tickets ni cerrar por el mero hecho de que exista código.

## 1. Punto de recuperación

- Repositorio ERCamilo/-Sistema-de-asistencia. PR #494 borrador, rama fix/absence-preservation-on-454-20261213, destino fix/firebase360-partial-write-397-20261208 (#454). Base comprobada 9ab499086500ad45def743256feeae0b24d05911. Versión provisional 1.7.172, no producción.
- Último commit de producto a este corte: 1afddde54570d00eebecc561d46ffd68acbf8d8e. CI completo anterior 49238957292 (c3793259) aprobado: 8586/8586 Jest, 806/806 suites, build, ratchet, release, 16 pasos Chromium y Cloudflare. Nuevos tres casos mixtos RED 11/14 -> GREEN 14/14; regresión focal 320/320 (15 suites). Emulador real 40/40 en dos suites con el nuevo cambio; los tres nuevos casos usan metadata SDK simulada. CI del nuevo HEAD debe comprobarse antes de integrar.
- EB34: ajuste de catálogo autorizado, tres aserciones intactas. Seis auditorías 99/99. Nuevo sello cuarto archivo 4dda8a833b95bfa5032b73531c4c8dfb3e2bc7eb (anterior 51d332a8ecb5c745b7b885f60896776edf496f0e). Los cinco restantes y el original #381 intactos. Detalles y comandos en ABSENCE_PRESERVATION_381_ON_454.md.
- #381 antiguo ba95f13a, abierto/conflictivo con main; se recuperaron partes, no está cerrado. #359 auditoría 45 original: global no comparable aún por fixtures asíncronos; último subconjunto de retención medido 22/24 (antes de últimos incrementos, no resultado actual). #480 original 18/29, 29/29 reportadas por el trabajador sobre #454 en copia temporal; no equivale a CI integrado. #493 f412769f CI verde, borrador hacia pre-produccion. No se ha fusionado ningún PR.
- A2: /home/ubuntu/worktrees/sa-audit-integration-454-20261213. No usar el worktree del trabajador #454 sin coordinación. Archivos no rastreados deliberadamente: audit-tests/, jest.deletion-safety.config.cjs, scripts/audit-deletion-safety.cjs (recuperados de #359) y enlace node_modules. No incluirlos accidentalmente con git add -A. Fuente original #359 08e4aad5, #381 ba95f13a; recuperación de d09b6726 y 93615aff.

## 2. Cola de integración — completar antes de abrir nuevas funcionalidades

| ID | Pendiente | Prioridad / costo | Criterio de cierre / dependencia |
|---|---|---|---|
| I01 | Certificación exacta del HEAD #494 | P0 / bajo | CI final completo, verificar hash y base vigente, 99/99, 40/40 emulador, nueva batería 14/14, seis sellos (uno actualizado con autorización); revisión independiente del cambio de metadata y del mirror. |
| I02 | Incorporar #494 a #454, no a main | P0 / bajo-medio | Trabajador verifica compatibilidad con su HEAD, conserva commits y pruebas, resuelve conflictos semánticos, repite CI + SDK. Solicitar autorización de integración si no existe explícita; mantener #454 borrador. |
| I03 | C.1b.2b del #454 / #490: asistencia zonal y carga por rango | P0 / medio-alto | Proteger proyección de memoria y persistencia durable, descartar callbacks antiguos por cuenta/obra/rango/época, preservar entradas locales y candidatos retenidos, cubrir pausa, recarga, cambios concurrentes. Coordinar #493. |
| I04 | H34–H38: guard de echo compartido, timers y saneamiento | P0 / medio | Cada operación libera sólo su propia protección; impedir publicación de memoria obsoleta después de una nueva admisión; proteger foto/duplicados, baseline y saneamiento automático. Reproducir carreras con dos conexiones antes de cambiar arquitectura; medir costo local. |
| I05 | Conservación y bajas explícitas: #361–364, #359/#381 | P0 / medio-alto | Ver apartado 3; pruebas originales antes de retirar ramas viejas. No confundir retención de ausencias con permiso de republicación. |
| I06 | Finalizar #454 A/B/C y certificar D | P0 / alto | Ver apartado 4; UI financiera sigue deshabilitada hasta protección integral y autorización. |
| I07 | Certificar #493 individualmente y preparar integración aislada | Alta / medio | Verificar H15–H22 contra último HEAD, navegación offline/0 h, cambios de vista, render/fallo, auth ABA, rango, pending writes, reanudación de listener. CI verde no basta. Usuario autoriza la promoción por separado. |
| I08 | Integración semántica de #454/#494 con #493 y pre-produccion vigente | P0 / medio-alto | Simulación anterior encontró 12 conflictos (app, Firebase, EmployeeRepository, Persistence, MainSyncStore, LoanDuplicateReview, MaintenanceUI eliminada, script nómina y cuatro de versión/caché). Recalcular en HEADs frescos; preservar contratos de ambas ramas y novedades/historial; no elegir ours/theirs global. Ejecutar todas las auditorías y UI. |
| I09 | Promoción y certificación conjunta en preproducción | P0 / alto | Rama de integración revisada, sin conflictos, CI, emulador, E2E, rendimiento/consumo; autorización explícita. No promover a producción automáticamente. |

## 3. Protocolo de conservación/eliminación — no resuelto por #494

| ID | Pendiente / ticket | Criterio de aceptación |
|---|---|---|
| E01 | #362: identidad durable de baja explícita | Evidencia por cuenta, entidad, obra, revisión, intención y fecha; operaciones idempotentes y trazables; no inferir baja de respuesta incompleta; separar edición, baja, archivo y restauración autorizada. |
| E02 | #364: replay de snapshots antiguos y clientes antiguos | Retener tombstones/evidencia incluso cuando el registro ya no esté en la lista viva; impedir reaparición por caché y edición posterior no autorizada; contemplar compactación, >300 marcas, diferentes dispositivos y reinicio. Mantener historial de nómina/préstamos. |
| E03 | #363: revisión de bajas y recuperación selectiva | Solucionador accesible, original/candidato/motivo durable, diferir o resolver sólo el afectado, notificar sin bloquear independientes; restaurar únicamente IDs seleccionados con autoridad explícita y verificación de dueño. |
| E04 | #361/#362: rutas no transaccionales y clientes legacy | Inventariar llamadas directas setDoc, migración, mirror legacy, inicialización, reintentos y eliminaciones físicas; impedir que una ruta eluda los contratos. Compatibilidad/migración y reglas reales, no prometer protección universal por localStorage. |
| E05 | #364: procedencia durable y eficiencia | Registro actual localStorage por UID/familia/ID, no compartido; comprobar pérdida/corrupción/cuota, persistencia entre sesiones y wipe multipestaña; medir cientos/miles de IDs y frecuencia de snapshots, considerar IndexedDB/ledger remoto sin nuevas lecturas innecesarias. No purgar evidencia activa automáticamente. |
| E06 | #359: adaptar fixtures originales a callbacks async | Recuperar 45 casos y distinguir fallos del harness de pérdidas reales; no reducir aserciones. Retención medida 22/24: (1) replay de empleado eliminado tras snapshot viejo, (2) desmarcación remota sin deletedAt. Para (2), revisar contrato: edición legítima a 0h debe seguir disponible; no prohibirla para pasar test. Coordinar #493. |
| E07 | #359/#381: retiro de ramas redundantes | Tras certificar implementación equivalente y pendientes separados, registrar qué commits y pruebas se recuperaron; cerrar/sustituir PR obsoleto sólo con autorización. |

## 4. Pendientes de F02 (#397/#454) según informe del trabajador y auditorías

| Bloque | Issues | Estado y criterio de cierre |
|---|---|---|
| A — protección financiera | #481, #484 | Protecciones implementadas parcialmente, #480 29/29 reportadas; ejecutar batería sellada exacta sobre candidato conjunto, pruebas reales productor/UI, ambas órdenes, eliminar/duplicado concurrente, abono exacto en transacción del cierre y no perder historial. |
| A — identidad/conciliación | #482, #483 | Identidad local y crédito/contrato en conflicto implementados; falta identidad distribuida de solicitud simultánea voz/manual, revisión de excedentes, resolución de términos, concurrencia y reintentos entre dispositivos. No aplicar crédito automáticamente. |
| B — #489 recuperación progresiva | #489 | Plan, dependencia, CAS, aislamiento y reanudación exacta implementados; ampliar resolución/reapertura a asistencia/cierres, conflictos remotos, decisiones versionadas, historial, no reenviar ACK, medir escaneo potencial O(n²) e índices por operación/grupo. 299/300 independientes, grupos realmente dependientes. |
| C.1 — memoria/listeners | #490 | C.1a, C.1b.1 y C.1b.2a avanzados, #494 cubre roster/mirror parcial; completar I03/I04, memoria-IDB-nube, cambios entre recepción y persistencia, reconciliación de estado antes de habilitar UI. Proteger edición ordinaria, pausa manual y operación de otra pestaña. |
| C.2 — respaldo | #491 | Revisión económica durable parcial; falta una captura coherente de toda superficie, referencias/historial omitidos, configuración, catálogo, obra pausada y registros sólo remotos. Si parcial, declarar cobertura verificable y no afirmar éxito total. #338/#348 relacionados. |
| C.3 — comprobantes/recibos | #492 | Bytes vs metadata, espejo privado Supabase, adjuntos ausentes/inaccesibles, retención de operaciones activas y pendientes, acceso/limpieza segura, mediciones 300/1000. Si se delimita alcance, informar al usuario y mantener issue abierto. |
| C.4 — interfaz | #363,#490 | Integrar botón real y detalle de grupos con revisión/diferir/excluir/reanudar segura. Mantener acceso a datos previos y no mostrar éxito completo con pendientes. No habilitar restore financiero antes de protecciones. |
| D — certificación | #400,#480 | 99/99 con sellos, 29/29 #480 exacta, emulador reglas reales, Chromium E2E dos cuentas/obras/dispositivos, una obra pausada, offline/recarga/cuota/ABA/conflicto, comparación por ID/importe/estado/relación/bytes y remote-only, no reenvío ACK. CI/build/release/Cloudflare, revisión independiente y aprobación. |

## 5. Plan maestro #395 — resto de fases

Estado de cobertura conocido (integrado parcial no equivale a certificación; no asignar porcentaje ficticio). Las mediciones/estudios pueden avanzar en paralelo en entornos aislados, no modificar simultáneamente las rutas críticas.

| Fase | Issue | Pendiente / aceptación |
|---|---|---|
| F01 | #396 | Observabilidad #411/#421 integrada; contrastar contadores con métricas oficiales y medir antes/después, no confundir SDK y facturación. |
| F02 | #397 | #454/#494, apartados 2–4. |
| F03 | #398 | Ciclo de vida listeners, coordinación global, cancelar obsoletos y demostrar que no duplica suscripciones. |
| F04 | #399 | #413/#414 integrados parcialmente; demostrar convergencia huérfanos, protección multiobra y saneamiento no destructivo. |
| F05 | #400 | Matriz integral de pruebas y regresiones conjuntas, evidencia exacta por versión. |
| F06 | #401 | Cola durable/reintentos/idempotencia: reutilizar #454/#418; completar fallos, aislamiento, estado durable y rendimiento. |
| F07 | #402 | Medir y eliminar guardados redundantes, consolidar huellas sin ocultar cambios reales. |
| F08 | #403 | Experimento A/B caché Firebase vs IndexedDB con datos sintéticos; no activar persistencia adicional sin evidencia. |
| F09 | #404 | Analizar tamaño de documentos/campos/índices, costo, latencia y límites. |
| F10 | #405 | Panel diagnóstico #412/#421; incorporar estados reales de recuperación, exportación redactada y razones verificables. |
| F11 | #406 | Estudio de arquitectura financiera; separar propuesta de ledger/rediseño de reparación urgente. |
| F12 | #407 | Evaluar SDK y compatibilidad en rama aislada. |
| F13 | #408 | Reproducir errores de consola, priorizar por impacto; no ocultar errores para limpiar logs. |
| F14 | #415 | #418 integrado: medir Caja Chica sin abrir módulo y al usarlo; comparar consumo real, tabs y períodos. |
| F15 | #416 | #421 observación por cuenta: calibrar y evaluar freno efectivo ante ráfagas; cuota compartida aún no garantizada. |
| Evolución | #461–467 | Aprovechar huellas, outbox y revisiones de #454; estudiar recepción incremental/checkpoints, hash y recuperación selectiva, adopción gradual por módulos/costo-beneficio. No migración integral antes de mediciones. |
| Futuro | #478, #485, #486 | Compresión/deduplicación de backup; próximo día de pago editable; refinanciamiento selectivo al confirmar nómina (tasa original, base/interés y selección por aprobar). Fuera de cierre inmediato. |

## 6. Reanudación y evidencias

Primero: leer HEAD y estado de #494/#454/#493, verificar que la rama remota corresponde al candidato, consultar CI exacto; revisar el último informe y los tickets. Mantener cambios acotados y publicar evidencia RED/GREEN, costo-beneficio, limitaciones y hash. No usar porcentajes de desarrollo como aceptación. No iniciar otra funcionalidad hasta concluir la integración de un bloque seguro.

Comandos (desde worktree aislado):
- npm test -- --runInBand --runTestsByPath js/tests/RetainedRecordsEgress381Audit.test.js js/tests/MirrorRosterPreservation381.test.js js/tests/DeletionAbsencePreservation.test.js
- npm run sw:precache && npm run build && node scripts/release-manifest.cjs --check --release --base 9ab49908 --head HEAD (actualizar base cuando cambie destino).
- Emulador: usar jest.emulator.config.cjs, FIRESTORE_EMULATOR_HOST en loopback, SA_EMULATOR_NODE_MODULES con SDK aislado, reglas de firestore.rules; ejecutar PartialEntityFence397.emulator.test.js y RetainedRecordsEgress381.emulator.test.js. Nunca usar cuenta/servidor de producción.
- CI anterior verde: https://github.com/ERCamilo/-Sistema-de-asistencia/actions/runs/49238957292. Informe complementario: ABSENCE_PRESERVATION_381_ON_454.md. Los logs /tmp de A2 son auxiliares, no único respaldo de resultados.

Decisión de alcance: #494 termina la conservación acotada, no el protocolo global de eliminación ni todo Firebase 360. Mantener tickets pendientes, ramas de trabajadores y main/pre-produccion sin cambios en esta entrega. No fusionar automáticamente.

## 7. Actualización posterior al corte — C.1b.2b.1
I01/I02: #494 MERGED por fast-forward a #454, 5b2cbc37; CI del padre 49251158327 aprobado. I03 avance parcial: proyección de asistencia zonal y cancelación de callbacks, 9/9 nuevas, 340/340 focales; detalles en FIREBASE_PARTIAL_ENTITY_SYNC_397.md. No se cierra I03: falta carga explícita por rango y merge durable de #493, además de I04 y posteriores. Se conserva el orden y los bloqueos del inventario. No abrir otro PR para este incremento si el HEAD del padre sigue intacto.

## 8. C.1b.2b.2 — avance durable-first
I03: recepción zonal ya certificada en CI 49255942830 (8598/8598). Carga explícita incorpora merge transaccional con cola de restore y proyección previa a memoria, revision de pausa de #493, conserva lectura local y bloquea contexto obsoleto. 11/11 nuevos; 341/341 focales, 40/40 SDK regresión. El nuevo CI se verifica sobre HEAD exacto. I03 no cerrado: quedan contratos de cobertura de rango/UI #493, descarga manual y certificar concurrencia; I04 guard echo/timer/saneamiento es siguiente incremento de costo medio y beneficio crítico. No duplicar #493 ni elevar a main/pre-produccion. Informe F02 contiene RED/GREEN, limitaciones y costos.

## 9. C.1b.3a — propiedad entre módulos
I04 avance parcial: H34 reproducido y reparado entre catálogos, Caja Chica, mirror y asistencia. 1/6 -> 11/11, 356/356 focales, 40/40 SDK regresión. CI anterior 26983881 rojo por dos fixtures de ciclo de vida: e07adcea utiliza transacción real sobre fake-indexeddb sin cambiar aserciones, 30/30 local. Comprobar CI del HEAD. Siguiente C.1b.3b: ownership dentro de mirror/saver, contexto de sesión/obra/rango/pausa/época, post-sanitize y carreras después de proyección. No confundir canales separados con garantía total. Continúan los otros puntos I03–I09 y E01–E07. Detalles en FIREBASE_PARTIAL_ENTITY_SYNC_397.md.

## 10. C.1b.3b.1 — temporizador del mirror
CI del incremento anterior 49258316063 SUCCESS (8620/8620, 809 suites). I04/H35 avance: mirror con operación propia, cancelación de timer, auth/pausa/época, save y revalidación de restore antes de seguimiento; 10/10 nuevos, 367/367 focales, 40/40 SDK regresión. Pendiente C.1b.3b.2: guarda zonal por batch/contexto, serialización y cancelación de saver; C.1b.3c: atomicidad de purge/saneamiento, rutas ordinarias y timers restantes. No cerrar I04 ni #490. Limitaciones y evidencia en informe F02; CI nuevo debe verificarse sobre HEAD exacto.

## 11. C.1b.3b.2 — lotes de asistencia
CI del mirror 33ff7e0c: 8629/8630, único contrato estático del cortacircuito; reparado sin eliminar condición. Lotes serializados, lease propio por callback y fecha encolada, contexto y cancelación; dateKeys sin settings/catálogos salvo saneamiento con full save protegido. 7/7 nuevos de saver + 3 controles zonales, 389/389 focales y 40/40 SDK regresión. CI nuevo pendiente. I04 continúa abierto: siguiente C.1b.3c atomicidad de purge/saneamiento, revalidación de operaciones ordinarias, timers secundarios, fallo/reintento y E2E. I03 e I05–I09 y E01–E07 conservan pendientes. Ver informe F02 para alcance y limitaciones. Mantener #454 borrador, sin promoción.

## 12. C.1b.3c.1 — purga durable de puestos
CI de e478fb55 49268511014 SUCCESS. Nueva purga local atómica con cola y referencias durables, comparación de candidato/master y contexto; 13/13 nuevos, 370/370 focales, 40/40 SDK regresión. El saneamiento automático deja de encolar hard-delete remoto por homonimia; borrados explícitos no cambian. Queda riesgo de reaparición del duplicado remoto y costo de escaneo local; se prioriza conservación y se remite a E01–E07/#362–364. I04 sigue abierto: C.1b.3c.2 proteger remapeo/validación y guardados ordinarios, temporizadores secundarios, reintentos/feedback y E2E; no afirmar equivalencia financiera por nombre. Informe F02 e inventario conservan todas las dependencias. CI nuevo pendiente; #454 borrador.

## 13. C.1b.3c.2a — equivalencia antes de remapear
CI de 5fca4539 49348151402 SUCCESS. Se conserva el par de puestos cuando difieren condiciones, propietarios explícitos o asignaciones, o cuando el remapeo colisionaría con tarifas/horas; control transitivo de fuentes y snapshots históricos también en legacy. 11/11 nuevos, 376/376 focales, SDK 40/40. Contrato ordinario flag OFF actualizado explícitamente por seguridad. I04 permanece abierto: C.1b.3c.2b guardas de saneamiento ordinario y escritura durable frente a restauración concurrente, referencias no cargadas, timers, feedback, mediciones y E2E; protocolo E01–E07 sigue pendiente. CI nuevo por verificar. No promover #454.

## 14. C.1b.3c.2b.1 — frontera de saneamiento ordinario
CI de db6c5823 49349893653 SUCCESS. Saneamiento síncrono dentro de lectura protegida de cola/proyectos, difiere restore pendiente/dead o lectura fallida, contexto vigente; 9/9 nuevos, 395/395 focales, 40/40 SDK regresión. Se conserva compactación deshabilitada. I04 sigue abierto: C.1b.3c.2b.2 guardado ordinario y outbox posterior a validación, preservar edición legítima y originales durables si se admite restore después del callback; remapeo histórico, timers y feedback siguen pendientes. pre-produccion avanzó externamente a ca1e26ca, recalcular I07/I08 antes de integración. No promover #454. CI nuevo por verificar; detalles en informe F02.
