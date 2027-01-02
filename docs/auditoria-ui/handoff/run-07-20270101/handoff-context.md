# Run 7 — Checkpoint histórico para Codex / #608

**ARCHIVO DE TRASPASO — NO FUSIONAR, NO DESPLEGAR, NO ES RELEASE.** El parche histórico de este directorio preserva el estado experimental de diciembre de 2026 sobre el commit histórico `7bfca5d007fad2d0d3ea4a7ff776e3012aab5f9f`, no la versión de preproducción actual. El PR #550 sigue siendo el candidato P1 publicado y no debe sustituirse directamente con este árbol.

Issue de traspaso: https://github.com/ERCamilo/-Sistema-de-asistencia/issues/608

## Objetivo — traspaso de Run 7 a Codex (no es release)
Continuar el Run 7 sin perder el trabajo histórico ni duplicar los trabajos paralelos ya integrados. Coordinación #470, Caja Chica #434, Préstamos #433, maestro #439. Estado histórico 57.3% (42.7% restante); P1 ~93.8% técnico del candidato antiguo, **no** equivale a avance ratificado sobre la base vigente.

## Mapa de código y estado al 01/01/2027
- **#550** abierto y en borrador, cabeza `3967b24bcd82b86d6719d658b9a5c9ce286a9f7f` (v1.7.243), rama `feat/auditoria-ui-run-07-a-v243`; base histórica `7cc7e7e4f354b4be970908d7024be4854f590ec6`. P1 UI definitiva, 52 archivos, 8,808/8,808 Jest del corte; no integrar tal cual.
- **#551** fusionado el 30/12, cabeza final `205ea03803780f07fc75cb0ae5a3c9694f340a55`: guardas financieras, accesibilidad y UX Caja Chica. **#554** fusionado el 30/12, cabeza final `721c645ee5a32896ebdb638c51e7a2befa0355bd`: presets de cámara/compresión/recorte. Conservar ambas aportaciones. Los conflictos simulados previamente fueron 4 y 2 archivos funcionales respectivamente frente a #550, más 3 de versión; recontar sobre HEAD real.
- **#579** abierto (UX/a11y Préstamos); **#513** fusionado en main (protecciones de préstamos/cierres); **#517** borrador antiguo de Excel, 4.4.0 ya estaba en base de #550, verificar si queda un delta útil. No aplicar cambios antiguos encima de protecciones vigentes.
- Preproducción consultada: `1b2fa7c65adc56f20e9807c0fa72389535831615`. Hacer fetch y usar el HEAD vigente al comenzar; nueva rama aislada, no reutilizar el checkpoint como rama de entrega.
- Histórico A2 `/home/ubuntu/worktrees/sa-auditoria-ui-run-07`, HEAD `7bfca5d007fad2d0d3ea4a7ff776e3012aab5f9f`, 48 archivos modificados y 11 archivos nuevos (8 entradas de status, incluyendo directorio OpenSpec). Contiene P1–P5, pruebas y documentación; debe preservarse completo como referencia. El checkpoint de traspaso está siendo preparado; se entrega en este directorio como parche histórico verificable.
- P1 independiente en `/home/ubuntu/worktrees/sa-run07-p1-v241` (limpio, mismo SHA de #550). No tocar ni eliminar worktrees originales.

## Prioridad 0: integridad de comprobantes (bloqueante)
Revisión del 30/12: selección de foto asíncrona puede quedar asociada a otro gasto/obra si se cambia el contexto mientras se procesa. Pruebas sintéticas sobre #550 y su base: 1 PASS/3 FAIL. Sobre las cabezas **anteriores** de #551 (`08a14f59...`) y #554 (`5cc66047...`), 1/3 aprobadas en cada una. Las cabezas fusionadas son distintas: **reproducir sobre HEAD vigente; no inferir que persiste sin probarlo.**
Corrección aislada en A2 `/home/ubuntu/scratch/sa-run07/review-550-20261230/fix-preflight`: parche `pcPhotoEdit-fix.patch.gz` (SHA256 del contenido descomprimido `7cd624540c4afd43b46e94e466e2dd34d9f807d31402396e2151a766baf854b5`) y `Run7ReviewPhotoRace-expanded.test.js` (SHA256 `f7589451f90414d53f174d3db65bfeee985011a0ec9101654ce752ad3f674955`), ambos verificados byte a byte contra el candidato aislado. 1/8 → 8/8; 95 suites/1081 tests focalizados, 11 Chromium de búsqueda y visor, lint sin deuda nueva. Corrección **no publicada ni validada sobre base vigente**. Ver feedback #550 (comentarios 8210653546, 8210739868). Código de la corrección y pruebas se incluirá en el checkpoint como artefactos de referencia, no aplicado al árbol histórico.

## Entregas propuestas (PR pequeños, hacia pre-produccion)
- [ ] P0: reproducir guardas de foto sobre base vigente, corregir solo si necesario con tests rojo→verde. Comprobar gasto/obra/cuenta/período/sesión, selección superpuesta, edición sin perder cambios; no tocar datos reales.
- [ ] P1 (7A/E.4): reconciliar #550 con base nueva vía diff semántico; conservar guardas #551, #554, recibos, aislamiento, backup/Excel, Ajustes, NCF, descripción y filtros. Retirar legacy únicamente tras paridad, revisar UI y focus. Evitar downgrade de release y cambios de persistencia.
- [ ] P2 (7B): aprovechar #554; completar cierre de MediaStream al ocultar/cerrar, invalidación de operaciones tardías, ownership ObjectURL/bitmap/PDF, avisos calidad, contexto de cuenta/obra/pantalla y pruebas navegador real/sintético.
- [ ] P3 (7C.1): paridad financiera de Préstamos manteniendo vista legacy. Preservar #513 y otros hotfixes; coordinar #579; revisar cuotas, contrato refinanciado, abonos, capacidad, preferencias, historial, exportación, voz (local), offline/multiobra. No modificar contratos financieros por conveniencia visual.
- [ ] P4 (7C.2): retirar EmployeeLoansDetail/toggle solo después de paridad de P3; migrar CSS/SVG/control nativo, accesibilidad y preferencias.
- [ ] P5 (7D): movimiento reducido, transiciones localizadas, foco/scroll, axe, limpieza final y verificación post-integración.

## Documentación / criterios
Leer `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md`, `design.md`, `docs/auditoria-ui/run-07-plan-visual.md`, `docs/auditoria-ui/run-07-bitacora.md` y `openspec/changes/auditoria-ui-run-07/` del checkpoint y del candidato #550. Distinguir pruebas de cada SHA de la base actual. Actualizar fases/pasos/porcentaje y bitácora.
- Pruebas rojo→verde, matrices camino feliz/casos borde, hashes en artefactos, Jest completo, lint:state, build, precache, `Run4CodeSplitting.test.js`, scripts Chromium de workflow, axe 320/390/1440 y texto 100/200%, reduced motion, comprobaciones manuales.
- No introducir innerHTML inseguro, inline handlers, transition:all o deuda nueva. Funciones nuevas/modificadas ≤60 líneas. No modificar hooks, no forzar push, no simular juicios/CI.
- Cada candidato aislado requiere versión única coherente con pre-produccion, historial intacto, manifest y build/cache sincronizados, revisión independiente/Endgame y gates sobre SHA exacto. Mantener PR en borrador para feedback; no fusionar checkpoint ni #550 sin reconciliación, validación y aprobación de integración.
- No desplegar, no operar Firebase/Supabase de producción ni datos reales.

## Cómo recuperar los artefactos
En `docs/auditoria-ui/handoff/run-07-20270101/` están el parche y las ocho pruebas exactas del preflight de #550, con sus hashes y logs seleccionados. El fichero de pruebas tiene extensión .txt para que no lo ejecute Jest en el árbol histórico. Para una evaluación del candidato #550, copiar ese archivo a `js/tests/Run7ReviewPhotoRace.test.js` en una rama aislada de ese SHA; correr antes de aplicar el parche. Para preproducción actual, adaptar los tests y la corrección si procede: **no aplicar el parche ciegamente**. Usar la matriz roja/verde; no modificar expectativas para esconder errores. Los logs de #551 y #554 corresponden a versiones anteriores a las fusionadas. El checksum de las 59 rutas históricas se registra separado de los artefactos añadidos al traspaso.
