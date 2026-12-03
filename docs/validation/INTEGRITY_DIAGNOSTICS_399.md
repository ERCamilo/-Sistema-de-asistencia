# F04 #399 — observación no destructiva, fase 1
Base main 9f26894a, v1.7.164. No cambia las reglas de reparación, marcas de tiempo ni envíos a Firebase. No se activa el Centro de notas ni la compactación pausada por #409.

## Reproducciones y evidencia
- Fixture de asistencia: registro con updatedAt=10, puesto ausente y distribución de horas huérfana. Primera validación: 2 correcciones, marca sigue en 10. Segunda: 0. Merge remoto con updatedAt=20 y referencias antiguas: reaparecen ambas; nueva validación: 2. Nota conservada. Es una reproducción de un mecanismo posible, no atribución del incidente de campo a esa causa.
- Fixture multiobra: dos puestos Ayudante en obras A/B. Asistencia de B con ID legacy equivalente; el mapa actual elige el primer nombre, A. Se reproducen 2 remapeos. Prueba de caracterización del defecto, no aceptación del comportamiento.
- Ruta estática: mirror y carga inicial zonal llaman al validador y luego force-save sin dateKeys; _executeSave solo encola diarios si recibe fechas. Mirror excluye asistencia. No se afirma haber reproducido todavía el ciclo completo de outbox con dos dispositivos.
- En campo se observaron 190/1/191/191 correcciones, pero los registros originales no identifican categorías ni referencias individuales. No afirmar causa ni ahorro de cuota.

## Instrumentación
- Categorías exactas en unidades del contador legacy (una lista de puestos o distribución de horas corregida cuenta una vez aunque contenga varias referencias); guardas cuentan afectados, nunca correcciones.
- Fuente: manual, local-save, local-load, legacy-load, post-mirror, zonal-initial.
- HMAC-SHA256 truncado a 128 bits con secreto aleatorio local de navegador. No exporta clave, ID original, importe, nombre, nota, fecha de asistencia o proyecto original. Fecha/obra pseudónimas. El secreto no es compartido entre navegadores: no permite cruzar dispositivos; inicialización concurrente de pestañas puede dividir muestras. No es anonimización absoluta frente a quien tenga acceso al secreto local.
- Sin WebCrypto/almacenamiento, mantiene cantidades y marca muestras omitidas; sin hash débil alternativo. Firmas asíncronas sin await adicional para la reparación. Si cruza medianoche o el reloj retrocede y no coincide el día del tracker, detalle puede descartarse; agregado legacy se conserva.
- Hasta 256 muestras/ronda, 12 rondas conservadas por sesión/día, límite existente 40 registros/7 días. Puede haber muestras omitidas y rondas fuera de retención; recurrencia = misma huella en más de una ronda retenida, no prueba convergencia ni cantidad global. IDs financieros recuperados y compactaciones solo agregados; guardas sin muestra individual. Borrado local elimina secreto y estadísticas; otra pestaña antigua puede seguir registrando datos pseudónimos.
- Panel Actividad e integridad > Detalle de integridad, y export .log existente; sin tráfico Firestore adicional. Coste local de firmas y tamaño de diagnósticos debe medirse antes de ampliar límites.

## Validación
61/61 focalizadas (IntegrityDiagnostics399, FirestoreTracking396, FirebaseDiagnostics405, LocalWipeServiceTests, IntegrityFixStampsTests, DataIntegrityTests): dos reproducciones, estabilidad/rotación HMAC, recarga IDB, límite, omisión sin crypto, limpieza, clasificación. Chromium 6/6 (320/390/1440 px, movimiento normal/reducido), con WebCrypto real en loopback, dos rondas y recurrencia visible, cero solicitudes externas. Datos sintéticos. CI general pendiente.
## Siguiente fase
Reparación de convergencia: preservar referencias ambiguas, autoridad de catálogo y ámbito de obra; pruebas rojas de no remapeo cruzado y de reintroducción remota; sellar cambio seguro sin ganar sobre edición nueva; diario por fecha después de persistencia durable; revisar loop breaker zonal y coordinar #361/#362/#397/#400. Comparar builds previos con fixture idéntica. No modificar producción ni relajar salvaguardas.

## Corrección de CI
El primer CI (8c87017d) dio 7942/7944: dos contratos estáticos buscaban literalmente validateDataIntegrity() sin argumento. Se actualiza exclusivamente la búsqueda de la llamada etiquetada local-load/zonal-initial; se conservan las aserciones de orden, guardado, índices y render. No se altera la lógica para satisfacer los tests.

## Revisión doble ciega 2026-12-03 (bdd29609 APPROVED): ajustes preventivos
- El borrado completo pausa y limpia el tracker antes de retirar el secreto local. La captura real consulta isActive antes de generar la clave y tras las esperas de WebCrypto; una ronda tardía no la recrea ni registra muestras después de pausar. Alcance misma pestaña; otras pestañas antiguas requieren coordinación posterior.
- Recuperación del temporizador al fallar schedule, exclusión de muestras guard-* y de rondas sin correcciones; etiquetas de respaldo y acceso opcional al modelo.
- Export JSON compacto (mismo esquema, sin pérdida de campos), disminuye bytes respecto a JSON indentado; no elimina el costo de cargar todo el informe en memoria. No se certificó rendimiento máximo en móvil.
- Para observación #414 compartida, retención independiente de hasta 12 rondas con reparaciones y 12 solo-guard por sesión/día. Guardas sin huellas no expulsan muestras de reparación. Modelo lee ambas particiones, incluidas sesiones antiguas, sin migración de esquema.
- Cuatro nuevos casos rojos antes de arreglar; seis nuevos casos totales, incluyendo carrera durante wipe real con dependencias sintéticas y agregación panel. 99/99 focalizadas (8 suites), 6/6 Chromium (320/390/1440, normal/reducido, cero solicitudes externas).
