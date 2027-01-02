# Run 7 — Mapa de implementación y entregas

Corte: 2026-12-27 · #470 / #434 / #433 / #439 · base original `7bfca5d0`; base actual P1 `7cc7e7e4` (`origin/pre-produccion`, 1.7.241, #547). Rama de trabajo general `feat/auditoria-ui-run-07`. Destino de todos los PR: `pre-produccion`.

**Punto actual:** 7A.8 / E.3. Candidato 1.7.243 local sobre #547 (1.7.241, 7cc7e7e4), stamp 2026.1227.203027. Workflow 26/26 PASS antes de extracción de Ajustes y actualización del stamp; extracción equivalente (14/14 escenarios) y validación posterior 263/263 focalizados, 843/843 suites, 8808/8808 tests, 163 funciones afectadas sin >60, build/lint/precache/manifiesto staged pre-produccion PASS. Repetición final de Settings/PWA/actualizaciones 3/3 PASS. Axe 24/24 previo, revisión manual y CI del SHA pendientes. Main falla por historia de releases divergente. No se ha autorizado commit, push, PR ni juicio. P2–P5 preservados.

Leyenda: ✅ verificado en el alcance indicado; 🟡 parcial, falta una prueba o parte de implementación; ⬜ pendiente. Una tarea parcial vale 0.5 y una completa 1 para estimar avance, nunca para declarar un gate aprobado. Las tareas de entrega tienen el mismo peso que las técnicas a efectos del indicador global. Evidencia actual: bitácora y logs del corte 152 suites / 1776 tests focalizados, lint:state sin deuda nueva, Chromium historial/rendimiento PASS. No equivale a CI global ni a aprobación de un PR aislado.

## 0 — Preparación y separación (coordinación)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| 0.1 | ✅ | Actualizar base y crear worktree/rama aislada. |
| 0.2 | ✅ | Leer issues, Libro y design.md; conservar #422 en pausa. |
| 0.3 | ✅ | SDD, requisitos, tareas, diseño y bitácora. |
| 0.4 | ✅ | Baselines focalizados de Caja Chica (1040) y Préstamos (698). |
| 0.5 | ⬜ | Revisión independiente de especificación; registrar hallazgos reales. |
| 0.6 | 🟡 | P1 aislado y probado sin módulos de Préstamos ni controlador de cámara modificado; snapshot del original preservado. P2–P5 aún sin aislar. |

## 7A — Caja Chica definitiva (P1)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| 7A.1 | ✅ | Inventario de paridad y regresiones antes de retirar legacy. |
| 7A.2 | ✅ | NCF, descripción y declaración manual de comprobante; preservar edición durante repintado. |
| 7A.3 | ✅ | Búsqueda/filtros, pendientes visibles, conteo y paginación sin duplicados. |
| 7A.4 | ✅ | Guardar contador al confirmar borrador y bloquear edición de períodos cerrados. |
| 7A.5 | ✅ | PettyCashScreen única, eliminar _projectBody, editor/tabla antiguos y toggle; ignorar preferencias anteriores. |
| 7A.6 | ✅ | Tarjetas semánticas, teclado, Escape y retorno de foco; Chromium focalizado. |
| 7A.7 | ✅ | CSS/SVG/tokens y formularios: 0 atributos style HTML en los cuatro componentes; recuadro y divisor rehidratados mediante DOM con valores validados. 163 funciones afectadas en 14 archivos de producción, ninguna supera 60 líneas en el corte AST final. |
| 7A.8 | 🟡 | P1 en base 1.7.241 (candidato 1.7.243): 4/4 regresiones, 1328/1328 focalizados de reconciliación, candidato final 8808/8808; extracción Ajustes equivalente y guard nuevo; búsqueda/visor/Ajustes PASS y axe 24/24. Auditoría manual ampliada pendiente; PDF real/contexto captura corresponden a P2. |

## 7B — Cámara y recursos (P2)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| 7B.1 | ✅ | Detener MediaStream al ocultar/cerrar/pagehide; desconectar video. |
| 7B.2 | ✅ | Invalidar solicitudes tardías y reanudar solo por acción explícita. |
| 7B.3 | ✅ | Conservar tanda/partes largas; liberar bitmap tardío; prueba Chromium sintética. |
| 7B.4 | ✅ | Ownership de ObjectURL de cámara/editor, descargas, esquinas y fallos de bitmap; SafeHtml en cámara/esquinas. |
| 7B.5 | 🟡 | PDF mantiene URL hasta cerrar (Jest PASS); falta comprobar abrir PDF real y liberación en navegador. |
| 7B.6 | ✅ | Aviso ShotQuality accesible no bloqueante y tipografía offline. |
| 7B.7 | ⬜ | Aislar captura/editor ante cambio de cuenta, obra, período, pestaña o pantalla durante operaciones asíncronas. |
| 7B.8 | ⬜ | Validar cámara/visor real en móvil/escritorio, axe y regresiones integrales de P2. |

## 7C.1 — Equivalencia financiera sin retirar legacy (P3)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| 7C.1.1 | ✅ | Baseline e inventario inicial de diferencias entre vistas. |
| 7C.1.2 | ✅ | Abono de una cuota, varias, parcial y regreso de total a parcial. |
| 7C.1.3 | ✅ | Usar contrato refinanciado vigente, no modalidad original. |
| 7C.1.4 | ✅ | Mostrar número, importe y fecha de próxima cuota. |
| 7C.1.5 | ✅ | Alta de préstamo desde selector y acceso directo de empleado. |
| 7C.1.6 | ✅ | Aislar borradores al cambiar empleado; verificar integración de voz. |
| 7C.1.7 | ⬜ | Medidor de capacidad en alta/refinanciación; sueldo, carga, retenciones, sugerencias y riesgo. |
| 7C.1.8 | ⬜ | Paridad de refinanciamiento contractual en cuotas: monto, tasa, calendario y persistencia. |
| 7C.1.9 | ⬜ | Preservar preferencias útiles de KPI, densidad, orden y capacidad; decidir migración equivalente si no caben tal cual. |
| 7C.1.10 | 🟡 | Matriz restante: acuerdos, abonos, anulaciones, cierres, consolidación, historial, exportación, filtros/orden, voz, offline y multiobra. Hay pruebas previas; falta comparar cada operación con legacy. |

## 7C.2 — Retiro definitivo y limpieza de Préstamos (P4)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| 7C.2.1 | ⬜ | Promover LoanAccountView y migrar/ignorar la preferencia classic con prueba. |
| 7C.2.2 | ⬜ | Retirar EmployeeLoansDetail y dependencias exclusivas tras aprobar paridad; preservar helpers compartidos. |
| 7C.2.3 | 🟡 | Convertir los seis controles previstos en botones; tres conversiones de cuenta/cartera verificadas, inventario final pendiente. |
| 7C.2.4 | 🟡 | Migrar estilos/SVG restantes de LoansLedger y paneles: LoanPortfolioView 9→0, falta el resto. |
| 7C.2.5 | ⬜ | Validar flujos de cartera/cuenta definitivas, preferencias antiguas, datos históricos, Chromium/axe. |

## 7D — Movimiento, accesibilidad y saneamiento (P5)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| 7D.1 | 🟡 | prefers-reduced-motion en loan-account.css; regla introducida, verificar estado final inmediato. |
| 7D.2 | ⬜ | Transiciones localizadas de historial, duplicados, consolidación, exportación y otros paneles; sin reanimar shell. |
| 7D.3 | ⬜ | Conservar foco/scroll y feedback; validar teclado, móvil y texto 200%. |
| 7D.4 | 🟡 | Guard estático: SafeHtml, CSP, cero transition:all, ≤60 líneas en funciones nuevas/modificadas y Run4CodeSplitting. Splitting y lint focalizados verdes; longitud y alcance global pendientes. |
| 7D.5 | ⬜ | Auditoría axe-core WCAG 2.1/2.2 AA integral en ambas áreas a 320/390/1440 px, 100%/200%, movimiento normal/reducido. |

## E — Entrega y revisión (se repite por PR; consolidación al final)

| Paso | Estado | Cambio / criterio de cierre |
|---|---|---|
| E.1 | 🟡 | P1: candidato final 843 suites / 8808 globales PASS; 263/263 focalizados de Ajustes/rebase tras extracción. Intermitencia previa de regex SaMutationAudit documentada. Lint/build/precache PASS, 163 funciones afectadas sin >60. Otros PR sin gates. |
| E.2 | 🟡 | P1: búsqueda 8/8, visor 3/3, Ajustes PASS (observación contraste calendario), axe 24/24 sobre 1.7.241. Workflow local 26/26 PASS antes de extracción y stamp; incluye virtualización 560 y asistencia en modo idle del CI; enfoque fuera de idle no revalidado integralmente. Ajustes, PWA y actualizaciones repetidos después de extracción y stamp: 3/3 PASS. CI del SHA y auditoría manual pendientes. |
| E.3 | 🟡 | P1: candidato 1.7.243, stamp 2026.1227.203027, manifiesto pre-produccion PASS. main usa otra entrada 1.7.241: check contra main falla. Coordinar sin reescribir historial; verificar staged/HEAD después de autorización. |
| E.4 | ⬜ | Día del Juicio consolidado, dos jueces flash independientes en paralelo; autorización previa, corregir BLOCK y repetir. No simular capacidad no disponible. |
| E.5 | ⬜ | Autorizaciones explícitas commit/push/PR borrador por candidato, reviews y feedback en GitHub vinculados al SHA; responder hallazgos, actualizar evidencias y solicitar aprobación. |
| E.6 | ⬜ | CI verde y aprobación explícita del usuario para integrar a pre-produccion; verificar merge, base y siguiente candidato; cierre final del Run 7. |

## PRs propuestos — todos a pre-produccion

| PR lógico | Alcance | Dependencia | Condición para abrir borrador | Estado de integración |
|---|---|---|---|---|
| P1 | 7A Caja Chica definitiva | Ninguna del Run 7 | Candidato 1.7.243 local, 26/26 workflow y 8808/8808 Jest; solicitar autorización de commit, coordinar discrepancia de manifiesto, publicar borrador solo tras autorización y obtener feedback/CI antes de integrar. | No listo para integrar |
| P2 | 7B Cámara y recursos | P1, salvo independencia demostrada | Ciclo de vida/ownership/contexto y pruebas reales | No listo |
| P3 | 7C.1 Paridad de Préstamos (mantener legacy) | Independiente de P1/P2 si el diff y los tests lo demuestran | Capacidad/refinanciación/KPI/matriz completa | No listo |
| P4 | 7C.2 Préstamos definitivos | P3 integrado | Equivalencia demostrada, retiro, estilos y accesibilidad | No listo |
| P5 | 7D Movimiento y cierre técnico | P1–P4 integrados | Validación integral, saneamiento y juicio consolidado autorizado | No listo |

Identificadores P1–P5 son lógicos; no son números reales de GitHub. Ramas propuestas `feat/auditoria-ui-run-07-a`, `-b`, `-c1`, `-c2`, `-d`; conservar worktree original como referencia sin borrar trabajo. Antes de preparar cada candidato actualizar base remota, trasladar únicamente cambios pertinentes (incluidas pruebas), revisar dependencias/solapamientos y comprobar el diff. No apilar PRs dependientes directamente contra pre-produccion mientras la dependencia no esté integrada; si un cambio no es separable, documentar y consultar antes de agrupar. P3 puede avanzar en paralelo a P1/P2 en worktree independiente; priorizar terminar P1/P2 antes de acumular más cambios. No se inicia nueva implementación en el worktree compartido sin verificar concurrencia.

## Estados de PR y feedback

Local → candidato aislado → pruebas preliminares → autorización de commit/push/apertura → borrador → review/feedback → correcciones y revalidación del SHA → todos los gates verdes → aprobación explícita → listo para integrar → merge autorizado → verificación post-merge. El borrador puede recibir comentarios antes de superar todos los gates; no equivale a permiso de merge. Para marcar listo, exigir scope limpio, evidencia completa, release-manifest, CI, sin conflictos ni bloqueantes y feedback de aceptación explícito del usuario sobre el SHA actual (si cambia, repetir revisión de lo afectado). Conservar política ask-always; aprobación de una review no autoriza automáticamente una acción distinta. Cada PR tendrá título con fase, requisitos, lista de cambios, pruebas, riesgos, dependencias, instrucciones de revisión y resultado del feedback. No usar CHANGE_REQUESTS como aceptación ni confundir un comentario informativo con permiso de integración.

## Encabezado obligatorio de cada avance

`Run 7 | Fase/subfase/paso | PR lógico / número real si existe | avance global / restante | implementación / restante | estado del PR | próximo paso / bloqueante`

Añadir al cierre de cada avance evidencia (verde → rojo → verde), cambios, riesgos/decisiones, y si el PR está listo para revisión o integración. Actualizar este mapa, tareas SDD y bitácora. El progreso de código es distinto al progreso de entrega: una casilla verificada en rama combinada requiere revalidación en candidato aislado. No contar PR como integrado hasta confirmar merge real.
