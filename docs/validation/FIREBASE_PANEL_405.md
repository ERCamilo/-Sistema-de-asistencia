# Firebase 360: panel de diagnóstico visual (#405)
PR apilado sobre feat/firebase360-local-tracking-396 (#411), base 5fbdf5c9. Candidato 1.7.164. No fusionar antes de certificar el motor y redirigir la base a main.

## Alcance
- Acceso Centro de sincronización > Diagnóstico Firebase. Diálogo nativo, sin cambios de datos de negocio. readReport() y exportReport() se inyectan, fuente real firestoreTracker.report() (IndexedDB local). Actualización manual; no timer de sondeo ni Firestore nuevo. El panel conserva el acceso a exportar .log. No sube informes.
- Portados los módulos reales Spending ring, Stacked bars y motion.js del archivo laboratorio-movimiento(1).html (2026-11-29). Se usa makeRoller del anillo para KPI de solo lectura; sin botones de incremento. Adaptación proporcional sin suelo de tamaño, categorías y valores reales, anillo interactivo y selección de día, nombres en español. Context Meter es una adaptación ligera del patrón de barra de proporciones, NO el módulo completo. Time Scrubber y Step Player son opcionales fuera de alcance.
- Atribuciones en js/modules/features/diagnostics/lab/THIRD_PARTY_NOTICES.md (Bencho MIT © Lorenzo Cabra). Sin dependencia nueva ni recursos externos.
- Agregación pura: operaciones observadas por SDK, no cuota, no facturación. Mutaciones confirmadas incluyen altas, cambios y bajas, sin sumar el commit y sus documentos dos veces. Errores de operaciones principales, retiradas de consultas distintas de eliminaciones remotas; origen cache/server/pending/unknown. Aperturas/cierres son eventos, no número actual activo. Guardados/integridad agregados; huellas individuales siguen en #399. No atribuir actividad por usuario. Los gráficos agrupan categorías menores, desglose completo si hay más de cinco.
- Ventanas sesión actual, hoy UTC, 7 días UTC. Día sin muestra distinto de cero. Solo últimos eventos retenidos, no serie horaria. Advertir límite 40 registros de sesión y día en total, overflow, memoria-only y reloj anómalo. No calcular porcentaje de cuota oficial. La versión visible corresponde a la app actual, no a todas las sesiones históricas.
- Usa 44px para controles principales y leyenda/días como alternativa textual y táctil a arcos/barras estrechos, teclado, movimiento reducido, cierre/limpieza de animaciones y devolución de foco. Prueba con datos sintéticos y bloqueo de red externa, no producción.

## Validación
- Jest FirebaseDiagnostics405.test.js + FirestoreTracking396.test.js: agregación, no doble conteo, ventana, ausencia de muestra, clasificación, retención, privacidad. 16/16 antes de revisión final de UI.
- CHROMIUM_PATH=/snap/bin/chromium node scripts/check-firebase-diagnostics.cjs: 320/390/1440px, reduced y no-preference (6 escenarios), filtros, interacción, foco, actualización y callback de exportación; cero solicitudes externas y errores JS. No afirma descarga nativa iOS ni SDK real.
- npm run build; npm run sw:precache; npm run test:release. CI general posterior a push.
- Pendiente: verificar flujo completo en app publicada con SDK exacto y cuenta de pruebas autorizada, export real en iOS/Android, revisión independiente de accesibilidad/contraste, perfilado CPU/memoria y comparación de métricas oficiales. No producir consultas contra Firebase de producción.

## Integración y rollback
Mantener #411 como base hasta corregir y validar sus contratos. No mezclar panel con cambios de sincronización. Retarget a main cuando el motor esté integrado. Revertir solo PR del panel conserva motor y exportación de F01; no borra estadísticas ni datos de negocio.

## Revisión independiente y reparación (2026-12-03)
Base actual: main 0b3dee6e (v1.7.163, #411 ya integrado); revisión previa #412 157e598b, sincronizada en 0ebdff8e.
- R01: tres pruebas nuevas inicialmente rojas (ventana sesión de 8 días, fecha futura tras retroceso del reloj, cadenas arbitrarias en timeline). Se usa una ventana común de hasta siete días para KPIs, anillo, barras y eventos; si hay registros de sesión excluidos se avisa. Se conserva la advertencia de reloj y no se atribuye actividad a fechas inexistentes. Las seis pruebas del modelo pasan.
- R02/R04/R06: se reproduce Escape con el manejador real de app y overlay inferior; el diálogo superior gestiona Escape y conserva el inferior y su foco. El arco enfocado libera selección antes de cerrar el diálogo. Alta del controlador solo tras showModal exitoso; reabrir enfoca cerrar. Se conserva última muestra ante fallo de refresh.
- R03: sustitución de interpolaciones de etiquetas de barras y separador del contador por textContent y nodos DOM. Prueba adversarial con etiqueta HTML tratada como texto, sin crear img.
- R05/R07: selección silenciosa evita doble actualización de detalle; ResizeObserver recompone gráfico preservando día seleccionado y se desconecta al cerrar; fallback resize. No introduce solicitudes a Firebase.
- Navegador 320/390/1440px × movimiento normal/reducido: seis escenarios aprobados con overlay inferior, handler real, rotación/redimensionamiento, selección, fallo de lectura, reapertura, foco y callbacks de exportación, sin solicitudes externas.
- Certificación complementaria de #411 (ya fusionado): SDK npm firebase 10.8.0 real en laboratorio aislado /home/ubuntu/sa-sdk108-tracking-lab, Java 21, emulador Firestore v1.22.0 en 127.0.0.1:8897, proyecto demo-sa-tracking108, reglas sintéticas. Wrapper original de main, 31 eventos observados; lectura, consulta, transacción, batch, listener, retirada y denegación PASS; sin rutas sensibles. Ejecución Node del SDK, no la compilación CDN del navegador; quedan pendientes comprobación de integración completa de app y descarga iOS/Android. Sin datos ni llamadas a producción. Resultado /tmp/sa-sdk108-result.log, script sdk-test.cjs del laboratorio.

## Cierre de mejoras opcionales del re-juicio
- Traducción de queued como En cola en cronología, sin confundirlo con mutación confirmada.
- Ancho efectivo [210,560] antes de comparar y reconstruir gráfica. Se verifica identidad DOM al variar host 600→650 px, sin reconstrucción.
- Extracción del manejador real de teclado con índices validados. Se prueba selección de fecha observada distinta de la última tras redimensionar y preservación de detalle.
- Sesión antigua fuera de ventana: mensaje específico de ausencia de muestras dentro de siete días UTC, no afirmación de ausencia de actividad histórica; no se inventan datos.
- 33/33 pruebas focalizadas y 6/6 escenarios Chromium (320/390/1440, normal/reducido); incluyen traducción, cap de ancho y sesión antigua. Sin red externa. Se mantiene pendiente validación manual en SDK CDN/navegador y descarga móvil nativa.
