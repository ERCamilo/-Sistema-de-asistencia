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
