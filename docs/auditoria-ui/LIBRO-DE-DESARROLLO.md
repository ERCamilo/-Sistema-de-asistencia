# Libro de Desarrollo — Auditoría UI/UX, Seguridad y Rendimiento

Este documento actúa como índice vivo del proceso de mejora continua sobre **Control de Asistencia**, manteniendo trazabilidad estricta entre especificaciones SDD (`openspec/changes/`), pruebas automatizadas (`js/tests/`), bitácoras de ejecución y los issues de GitHub ([#439](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/439)).

---

## 1. Constitución de Ingeniería

**Jerarquía de decisiones (orden de prioridad innegociable):**
1. **Funcionalidad y resiliencia** (offline-first, cero regresiones de datos/cálculo, rollback seguro)
2. **Secure by default** (diseño Poka-Yoke, escape por defecto, verificación independiente)
3. **Documentación** (SDD + bitácoras + trazabilidad bidireccional `REQ-*`)
4. **Accesibilidad y comodidad** (A11y, teclado, ARIA, lectores de pantalla, ergonomía móvil)
5. **Optimización y velocidad** (60 FPS, payload reducido, code-splitting)
6. **Complejidad visual** (solo la mínima necesaria para claridad operativa)

**Disciplinas obligatorias por Run:**
- **SDD (`openspec`)**: propuesta + spec RFC 2119 + diseño + tareas + política `ask-always`.
- **EGM (`elephant-goldfish-model`)**: revisión de especificaciones por subagentes Goldfish sin contexto previo.
- **Modern Web Guidance**: consulta de guías modernas Baseline antes de editar HTML/CSS/DOM/JS cliente.
- **Script-First TDD**: scripts deterministas en `scratch/` validados `Rojo → Verde` para análisis o ediciones `≥3` archivos.
- **TDD + Property-Based Testing**: `Rojo → Verde` en arreglos/hallazgos; `Verde → Rojo → Verde` en cambios de arquitectura; bombardeo determinista de casos extremos.
- **Poka-Yoke + NASA Power of 10**: estados inválidos imposibles por construcción; funciones `≤60` líneas, cotas explícitas, aserciones de precondición y cero código muerto.
- **Cloudflare Security Audit + Día del Juicio (`judgment-day`)**: verificación independiente de seguridad y revisión adversarial dual ciega (máx. 2 rondas) antes de aceptar cada slice/PR importante.
- **Trazabilidad Bidireccional**: cada `REQ-*` enlaza a código y test, y cada cambio de producción enlaza a un `REQ-*`.

### Protocolo Operativo de Eficiencia y Subagentes (Validado en Piloto Run 1)
1. **Análisis previo de cada Run:** desglosar sub-runs, qué busca/mejora cada una y qué decisiones abiertas existen antes de empezar código.
2. **Caza y verificación 100 % Script-First:** análisis estáticos, búsquedas de seguridad/código muerto y chequeos de contrato mediante scripts deterministas en `scratch/` (`Rojo → Verde`), sin subagentes cazadores.
3. **Día del Juicio consolidado y bajo confirmación:** ejecutar al cierre del Run completo (no slice por slice), **preguntando siempre antes al usuario** y usando el **modelo ligero (`flash`)** por defecto.
4. **Subagentes limpios (sin skills extra ni Caveman):** invocar subagentes sin cargar skills adicionales ni bloques de estilo Caveman — únicamente con su objetivo puntual, alcance inmutable y formato compacto de salida — para consumir menos recursos y mantener el foco.
5. **Cierre explícito por Run:** anunciar cuando concluye cada Run con métricas verificadas, ganancia técnica y explicación clara orientada al cliente antes de abrir el siguiente Run.
6. **Modelo Coordinador + Verificador (a partir de Run 2):** el agente principal coordina y verifica (audita `pre-produccion`, prepara ramas e issues delegables con especificaciones y criterios de aceptación claros por Run, revisa PRs/ramas entrantes y valida CI antes de aprobar merges).

---

### Pruebas de Chromium del Run 5 en CI

En un PR, GitHub Actions compara los cambios acumulados desde el ancestro común con la rama base. Un cambio limitado a documentación, pruebas unitarias aisladas o funciones de Supabase permite omitir las tres comprobaciones de Chromium del Run 5. Si solo cambia uno de sus scripts, se ejecuta esa comprobación. Los archivos de la aplicación, las dependencias compartidas, los estilos, el workflow y las rutas sin clasificar activan las tres.

La subida a `main` ejecuta las tres comprobaciones. Cuando CI no puede calcular el diff, también las ejecuta. El job `Jest suite` sigue ejecutando Jest, el build y las demás verificaciones. Si cambia el alcance de una prueba de Chromium, revisa la selección en `scripts/run05-ci-selection.cjs` junto con la prueba.

## 2. Decisiones Bloqueadas

| Tema | Decisión | Estado |
| :--- | :--- | :---: |
| **1. Blindaje XSS** | **1-B** — Tagged template `html\`...\`` con escape por defecto y `unsafeHtml(raw, reason)` | 🔒 Cerrada |
| **2. Transición CSP (`_headers`)** | **2-C** — Doble cabecera: `Content-Security-Policy` enforcing (scripts `'self'`, sin `'unsafe-inline'`, sin IP dev) + `Content-Security-Policy-Report-Only` estricto (`style-src` sin `'unsafe-inline'`) para telemetría de Runs 3–10 | 🔒 Cerrada |
| **3. Tipografía y CSS** | **3-C** — Fuentes 100 % offline + `@layer` + CSS partido (núcleo + módulos bajo demanda) | 🔒 Cerrada |
| **4. Fluidez en Asistencia** | **4-C** — Mutación quirúrgica optimista + `content-visibility: auto` + persistencia tras paint | 🔒 Cerrada |
| **5. Retiro de vistas legacy** | Retiro en **Run 5** con migración automática de preferencias. El PR #422 sigue en pausa. | 🔒 Cerrada |
| **6. Pestaña Nómina en Perfil** | **6-C** — Pestaña unificada "Finanzas del empleado" en solo lectura | 🔒 Cerrada |
| **7. Presupuesto de slices y Libro** | **7-C** — Regla híbrida Google (`≤400` líneas lógica + slices *pure-delete/move*) | 🔒 Cerrada |
| **Motor PBT** | **PBT-A** — Helper determinista propio sin añadir dependencias npm | 🔒 Cerrada |
| **Retiro `MaintenanceUI`** | **1D-C** — Extraer `CloudReconcileModal`, asegurar equivalencia de tests en Verde, luego retirar | 🔒 Cerrada |
| **Eficiencia y Subagentes** | **Piloto aprobado** — Análisis previo por Run, caza 100 % Script-First, Día del Juicio consolidado en `flash` previa confirmación, y subagentes limpios sin skills extra ni Caveman | 🔒 Cerrada |

---

## 3. Índice de Runs y Bitácoras

| Run | Issues | Rama | Estado | Bitácora |
| :---: | :--- | :--- | :---: | :--- |
| **Run 1** | [#423](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/423), [#425](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/425) | `feat/auditoria-ui-run-01` | ✅ Completado ([PR #440](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/440) → `pre-produccion`, `v1.7.170`, `JUDGMENT: APPROVED`, `770/770` suites, `8,008` tests) | [run-01-bitacora.md](run-01-bitacora.md) |
| **Run 2** | [#424](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/424) | `feat/auditoria-ui-run-02` | ✅ Completado ([PR #448](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/448) → `pre-produccion`, `v1.7.172`, `JUDGMENT: APPROVED`, `773/773` suites, `8,041` tests, `16/16` Chromium) | [run-02-bitacora.md](run-02-bitacora.md) |
| **Run 3** | [#426](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/426) | `feat/auditoria-ui-run-03` | ✅ Completado ([PR #453](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/453) → `pre-produccion`, `v1.7.174`, `776/776` suites, `8,053` tests, `16/16` Chromium, CSS inicial `-79.0 %`, fuentes 100 % offline) | [run-03-bitacora.md](run-03-bitacora.md) |
| **Run 4** | [#427](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/427) | `feat/auditoria-ui-run-04` | 🚧 [PR #460](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/460) → `pre-produccion` (`v1.7.176`). Día del Juicio aprobado en segunda ronda. Ajuste de accesibilidad preparado en `v1.7.177` | [run-04-bitacora.md](run-04-bitacora.md) |
| **Run 5** | [#428](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/428), [#429](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/429) | `feat/auditoria-ui-run-05` | 🚧 En ejecución (#468) | [run-05-bitacora.md](run-05-bitacora.md) |
| **Run 6** | [#430](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/430), [#436](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/436) | — | ⏳ Pendiente | — |
| **Run 7** | [#434](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/434), [#433](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/433) | `feat/auditoria-ui-run-07` | 🚧 En ejecución: 7A CSS/teclado, 7B recursos, 7C paridad de abonos y alta (#470) | [run-07-bitacora.md](run-07-bitacora.md) |
| **Run 8** | [#432](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/432), [#431](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/431) | — | ⏳ Pendiente | — |
| **Run 9** | [#437](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/437) | — | ⏳ Pendiente | — |
| **Run 10** | [#435](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/435), [#438](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/438), [#439](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/439) | — | ⏳ Pendiente | — |
