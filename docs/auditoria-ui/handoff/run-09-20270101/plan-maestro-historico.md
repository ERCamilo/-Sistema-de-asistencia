# Run 9 — Plan maestro y seguimiento
14-12-2026 · #472 / #437 / #439 · Fase 3 de auditoría
Base original: 7bfca5d0; base actualizada: f493db60 (pre-produccion, v1.7.195); rama local feat/auditoria-ui-run-09.
Estado: 9A.1/A1.9, PR-1 local. 11/49 pasos cerrados (22%); 2 parciales, 36 pendientes sin iniciar; 38 sin cerrar (~78%). 0/7 PR integrados. Conteo de pasos, no de horas. Las puertas de entrega son independientes del porcentaje.
Nueva numeración operativa: 9A.1 agrupa los anteriores 9A.1 (confirmación) y 9A.2 (modularización); 9A.2 corresponde al anterior 9A.3 (Onboarding). Los REQ de SDD no cambian.

## 0 — Preparación (3/4)
- [x] 0.1 Leer issues, Libro y diseño.
- [x] 0.2 Fetch y worktree aislado.
- [x] 0.3 SDD, inventario y bitácora.
- [ ] 0.4 PARCIAL: baseline completa; dependencias y pruebas focalizadas realizadas.

## 9A.1 — PR-1: Reconciliación (8/9)
- [x] A1.1 Modal.confirm in-app.
- [x] A1.2 Concurrencia: cuenta, obra, fuente, destino, cierre, repetición y cancelación.
- [x] A1.3 Resultados: clasificación y presentación.
- [x] A1.4 Diagnósticos: presentación, archivo, exportación visual.
- [x] A1.5 Vista y selección financiera.
- [x] A1.6 Dependencias de puestos y líderes; conflictos y controles extraídos, regresión focalizada 245/245 PASS.
- [x] A1.7 Separar pasos y navegación; 245 regresiones + 4 nuevas pruebas focalizadas PASS.
- [x] A1.8 Calidad y seguridad focalizadas: SafeHtml, guardas de sesión, lotes de listas, 391 funciones/callbacks ≤55 líneas, contratos y carga diferida comprobados. Visual y auditoría integral en A1.9.
- [ ] A1.9 PARCIAL: 4/8 subpasos cerrados; Jest completo 8296/8296 PASS. Reflow móvil heredado detectado; falta corregirlo, completar Chromium/axe, versión y puertas.
  - [x] A1.9.1 Base actualizada.
  - [x] A1.9.2 Regresión focalizada (incluida en Jest completo).
  - [x] A1.9.3 Build, precaché y lint.
  - [x] A1.9.4 Jest completo: 809 suites, 8296/8296 PASS.
  - [ ] A1.9.5 Chromium: check-project-actions y mini-review-layout PASS; otros 17 checks del workflow pendientes.
  - [ ] A1.9.6 Auditoría parcial: 12 escenarios comparativos en pasos Obra/Resumen, métricas idénticas a base, axe 0; desbordamiento horizontal heredado a 320/390 px, requiere corrección y auditoría de restantes etapas.
  - [ ] A1.9.7 Versión y manifiesto de publicación.
  - [ ] A1.9.8 Revisión y autorizaciones.

## 9A.2 — PR-2: Creación y Onboarding (0/5)
- [ ] A2.1 Inventario de 67 estilos inline.
- [ ] A2.2 Migrar a clases CSS.
- [ ] A2.3 Morph Lista → Crear → Onboarding en mismo shell.
- [ ] A2.4 Foco, teclado y movimiento reducido.
- [ ] A2.5 Validar creación, cancelación, errores, layout, axe.

## 9B.1 — PR-3: Mini recepción y validación (0/6)
- [ ] B1.1 Inventario y baseline de contratos.
- [ ] B1.2 Pegado.
- [ ] B1.3 Conectados/Bandeja.
- [ ] B1.4 Validación.
- [ ] B1.5 Integración de etapas sin alterar aplicación.
- [ ] B1.6 Pruebas recepción, rechazo, reintento, wiring y lazy.

## 9B.2 — PR-4: Mini conciliación y resumen (0/6)
- [ ] B2.1 Conciliación SA↔Mini.
- [ ] B2.2 Tabla 3b.
- [ ] B2.3 Resumen.
- [ ] B2.4 Confirmación/aplicación explícita por día.
- [ ] B2.5 Reducir controlador, preservar contratos/persistencia/lazy.
- [ ] B2.6 Regresión de flujo completo y conflictos.

## 9B.3 — PR-5: Mini CSS (0/4)
- [ ] B3.1 Inventario y referencias visuales; 218 !important base, 222 históricos.
- [ ] B3.2 Eliminar !important mediante cascada.
- [ ] B3.3 Eliminar transition: all; movimiento reducido.
- [ ] B3.4 Layout, contraste, reflow, axe y mini-review-layout.

## 9C.1 — PR-6: P2P y recepción de empleados (0/4)
- [ ] C1.1 focus-visible en P2P.
- [ ] C1.2 Nombres y roles ARIA en MiniEmployeeIntakeUI.
- [ ] C1.3 Anuncios de estados, errores y resultados.
- [ ] C1.4 Teclado, P2PWiring y axe.

## 9C.2 — PR-7: Duplicados y reintento (0/5)
- [ ] C2.1 Focus trap DuplicatesScreen.
- [ ] C2.2 Focus trap ProjectDuplicatesScreen.
- [ ] C2.3 Retorno de foco y fallback al cerrar.
- [ ] C2.4 LazyModule: clase existente, medir ≥24px desktop/44px móvil.
- [ ] C2.5 Validación de teclado, carga y axe.

## 9D — Cierre integral (0/6)
- [ ] D.1 Verificar integración de PR-1 a PR-7.
- [ ] D.2 Jest completo, lint:state, precache, build, bundle.
- [ ] D.3 Todos los checks Chromium del workflow, mini-review-layout y check-project-actions.
- [ ] D.4 Axe WCAG 2.1/2.2 AA a 320/390/1440px y texto 200%, teclado y reflow.
- [ ] D.5 Versión, manifiesto, historial y bitácora.
- [ ] D.6 Juicio consolidado autorizado: dos jueces flash independientes en paralelo y corrección de hallazgos.
PR-8 únicamente si hay cambios de cierre; no PR vacío.

## Puertas de cada PR
G1 alcance acotado, base actualizada, SDD/bitácora y diff revisado.
G2 pruebas focalizadas y completas según #472, lint, precache, build, Chromium y axe.
G3 sin bloqueos, trazabilidad y versión coherente; APP_VERSION conserva historial, CACHE_VERSION y BUILD AST4 sincronizados. No tocar hooks.
G4 autorización explícita para cada commit, push y apertura draft. Validar candidato antes de commit y HEAD real con `node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD`; CI verde. Excepción hooks únicamente conforme #472.
G5 review independiente del head publicado, feedback y correcciones con evidencia.
G6 aprobación explícita sobre head vigente, CI verde, mergeable, sin bloqueos, convertir draft a listo; merge solo autorizado. Comentario de mejora no equivale a aprobación.
G7 comprobar integración en pre-produccion y empezar siguiente rama desde base actualizada. Nunca main. Ramas paralelas solo aisladas, sin arrastrar cambios sin aprobar.
Ask-always sigue vigente para juicio, commit, push y apertura. PR-1…7 son identificadores del plan, no números reales de GitHub.

## Estado y pendientes
809 suites, 8296/8296 PASS sobre f493db60 (Jest completo, 106.716s). Build, lint y precache PASS. PR-1 no listo para revisión/integración. Chromium: check-project-actions y mini-review-layout PASS. Comparación de asistente Obra/Resumen, 320/390/1440px y fuente raíz al 100/200%: 12 escenarios por variante, métricas idénticas y axe 0; reflow FAIL heredado en seis escenarios móviles, hasta 78px de desbordamiento. A1.9.6 no cerrado; prueba de fuente raíz no equivale a ampliar todos los textos definidos en px, ni a certificación completa WCAG. Evidencia reproducible en /tmp/run09-browser-review.cjs y JSON. Pendientes corrección de reflow, restantes etapas y pruebas Chromium, versión, manifiesto y autorizaciones. 30 alertas npm iniciales sin clasificar; disponibilidad de jueces flash pendiente.

## Formato de actualización obligatorio
Fase/subfase/paso | PR/estado | avance global/local y faltante | cambios | pruebas PASS/FAIL | bloqueos | siguiente paso | listo para revisión/integración: sí/no y motivo.
