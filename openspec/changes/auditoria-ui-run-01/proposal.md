# Propuesta SDD: Auditoría UI/UX — Run 1 (Seguridad XSS y Limpieza de Código Muerto)

**Estado:** Aprobado tras revisión EGM Goldfish (3/3 lentes) — Ejecutando Slice 1A
**Rama:** `feat/auditoria-ui-run-01` (desde `pre-produccion`)
**Issues vinculados:** `#423` (XSS), `#425` (Código muerto y exclusiones de `dist/`), `#439` (Índice maestro)
**Política de entrega:** `ask-always` (ningún `git commit`, `git push` o PR sin aprobación explícita del usuario)

## 1. Resumen Ejecutivo

El Run 1 resuelve los dos riesgos P0 de mayor retorno sobre inversión identificados en la auditoría de pantallas:
1. **Vulnerabilidades XSS almacenadas (`#423`)**: múltiples vistas y modales interpolan nombres de empleados, puestos, líderes, empresa, notas, descripciones de respaldo/conflictos, respuestas de clima y mensajes de error directamente en plantillas HTML sin escapar (y algunos sitios conservan handlers `on*` inline o sinks `Modal`).
2. **Código muerto y superficie innecesaria en `dist/` (`#425`)**: coexisten módulos sin instanciar (`VirtualScroll`), archivos huérfanos (`ExtractedDashboard.js`), líneas duplicadas (`js/app.js:1460-1461`), prototipos publicados en `dist/` (`Onboarding-funcional.html`, `_mobile_preview.html`, `pruebas/`, `screenshots/`) y la UI obsoleta de `MaintenanceUI.js` (donde solo `handleCloudReconcile()` permanece viva).

## 2. Decisiones Bloqueadas Aplicables

| Decisión | Selección | Impacto en Run 1 |
| :---: | :--- | :--- |
| **1-B** | Tagged Template `html\`...\`` con escape automático por defecto + `safeUrl()` + opt-out `unsafeHtml(raw, reason)` | Se crea el núcleo Poka-Yoke `SafeHtml.js` en el Slice 1A antes de migrar las vistas en 1B y 1C. Todo `on*` interpolado en vistas/modales tocados en 1B/1C se migra a `data-*` + listener delegado (porque `escapeHTML` no protege dentro de `on*`). |
| **PBT-A** | Motor determinista propio sin nuevas dependencias npm | Se implementa `js/tests/helpers/PropertyTest.js` (`mulberry32`, semilla fija, cota `MAX_SHRINK_STEPS`, ≥2,000 casos) cumpliendo `openspec/config.yaml`. |
| **1D-C** | Retiro seguro de `MaintenanceUI` en dos garantías | En 1D se extrae `CloudReconcileModal.js`, se migran las pruebas de contrato acopladas (`NameEscapingXssTests.js`, `AttendanceCleanupWiringTests.js`, etc.) verificando equivalencia en Verde sobre `DuplicatesScreen` + `CloudReconcileModal`, y entonces se retira `MaintenanceUI.js`. |
| **7-C** | Regla híbrida Google (`≤400` líneas de producción JS por slice lógico + slices dedicados *pure-delete/move*) | El Run 1 se divide en **4 slices atómicos (1A, 1B, 1C, 1D)** con trazabilidad bidireccional y bitácora en `docs/auditoria-ui/`. |

## 3. Alcance por Slices

| Slice | Título | Ciclo TDD | Presupuesto (diff JS prod, excl. tests/docs) | Requisitos |
| :---: | :--- | :---: | :---: | :--- |
| **1A** | Núcleo `SafeHtml` (Poka-Yoke) + Integración de Fronteras (`DOMDiff`, `RenderManager`, `Modal`) + PBT | `Rojo → Verde` (nuevo módulo) / `Verde → Rojo → Verde` (fronteras) | `≤400` líneas | `REQ-R1A-01` .. `REQ-R1A-08` |
| **1B** | Cierre XSS en Vistas Principales (`Header`, `AttendanceUI`, `EmployeesUI`, `AnalyticsUI`, `Profile`, `index.html`) | `Rojo → Verde` | `≤350` líneas | `REQ-R1B-01` .. `REQ-R1B-06` |
| **1C** | Cierre XSS en `Modal.js`, Modales de Formularios, Respaldo/Conflictos y Clima (`WeatherPanel`) | `Rojo → Verde` | `≤350` líneas | `REQ-R1C-01` .. `REQ-R1C-05` |
| **1D** | Limpieza de Código Muerto, Extracción de `CloudReconcileModal` y Exclusiones de `dist/` | `Verde → Rojo → Verde` | *Pure-delete/move* | `REQ-R1D-01` .. `REQ-R1D-05` |

## 4. Fuera de Alcance (No tocar en Run 1)

- No se modifican `_headers` ni se promueve CSP (pertenece a Run 2 / `#424`); los handlers inline `on*` fuera de las vistas/modales XSS tocados en 1B/1C también se completan en Run 2.
- No se cambia lógica de negocio, cálculos de nómina/préstamos, persistencia IndexedDB, reglas Firestore ni contratos de sincronización.
- No se agregan dependencias npm externas.

## 5. Plan de Rollback

- Run 1 no altera esquemas persistidos en IndexedDB, `localStorage`, Firestore ni formatos de backup.
- Cada slice es reversible de forma aislada revirtiendo los archivos modificados/creados en `feat/auditoria-ui-run-01` sin afectar datos de usuarios.
- En Slice 1A, `Sanitize.js` conserva intactos `escapeHTML`, `escapeAttr`, `safeText` y los enlaces globales `window.*`, garantizando compatibilidad regresiva total con cualquier consumidor legacy.
