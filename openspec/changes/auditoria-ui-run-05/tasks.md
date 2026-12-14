# Tareas del Run 5

- [x] 5A. Extraer SidebarNav, unificar SVG, añadir ARIA y movimiento reducido. Retirar navegación clásica y probar preferencias previas.
- [x] 5B. Extraer panel y migrar controles, iconos, estilos y transiciones de Asistencia.
- [x] 5C. Parchear filas y contadores, diferir persistencia y omitir layout fuera de pantalla. Probar concurrencia, filtros y recarga.
- [x] 5D. Ejecutar benchmark, axe-core, Chromium de CI, suite completa, lint, precache, build y Run4CodeSplitting.
- [x] Incrementar APP_VERSION, sincronizar CACHE_VERSION y BUILD en AST4 y verificar el manifiesto preparado contra origin/pre-produccion.
- [ ] Repetir la comprobación del manifiesto contra HEAD después del commit autorizado.
- [x] Actualizar bitácora con código, pruebas y evidencia por requisito.
- [ ] Solicitar cada confirmación de Día del Juicio, commit, push y PR.

- [x] S9: ventana adaptativa provisional, alturas variables, reutilización de nodos y fallback de teclado/móvil.
- [x] S9: pruebas unitarias y comprobación de aplicación real con 560 empleados, filtro, última fila, teclado, cambio a móvil y recarga.
- [x] S9: documentar el muestreo sin cuadros vacíos, las latencias de búsqueda y filtros, la persistencia tras recarga y la revisión independiente de los hallazgos del PR #488.
- [ ] S9: demostrar 60 FPS sostenidos y confirmar el umbral de virtualización con mediciones controladas. Distinguir latencia visible y tiempo hasta persistencia.

- [x] Review #488: superficies flotantes, contraste, objetivos táctiles, centrado, acceso inicial y scroll interno.
- [x] Review #488: ruta de fecha unificada, aviso de carga discreto y guard de contexto.
- [x] Review #488: comprobaciones permanentes Chromium, suite final y rejuicio. PR fusionado a pre-produccion.
- [x] Review #493: H15-G verificado de forma independiente en navegación y IndexedDB.
- [ ] Review #493: publicar y verificar H15-H en CI. Completar revisión del commit publicado y decidir integración a pre-produccion.
- [ ] Promoción a main: reconciliar historial publicado sin modificar .githooks; fuera del PR hacia pre-produccion.
