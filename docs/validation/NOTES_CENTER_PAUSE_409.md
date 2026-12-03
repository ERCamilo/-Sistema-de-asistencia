# Contención temporal del Centro de notas (#409)
Baseline: main 6eb486e4 (1.7.161); candidato 1.7.162. Relacionado con #395/#399/#400 y PR #384.

## Decisión
Desactivar por compilación el Centro de notas por tarjetas (NOTES_CENTER_CARDS_ENABLED = false). El centro muestra un aviso de pausa, no lista ni solicita historial, no registra gestos ni acciones nuevas. Los handlers de archivo, fijación, papelera, restauración y deshacer también tienen guardas directas. El editor ordinario de notas y las notas rápidas/por voz preexistentes permanecen disponibles. No hay flag remoto ni cambios de datos al arrancar.

## Segunda contención solicitada por el usuario
- NOTES_CARD_BACKGROUND_ENABLED = false: AttendanceMerge omite completamente el procesamiento nuevo de tarjetas cuando ambos registros carecen de noteCard. No se desactiva el merge previo de texto versionado, horas o posiciones. Si existe metadata noteCard, la compatibilidad mínima sigue resolviendo su revisión para evitar que una nota archivada o en papelera se pierda/resucite. No se crea metadata en registros ordinarios.
- ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED = false: se suspende temporalmente toda la compactación local de tombstones vencidos de asistencia dentro de validateDataIntegrity (incluida consulta de fechas al outbox, recálculo del índice y contador por compactación). Es una medida más amplia que el cambio de notas #384; conserva también tombstones sin nota. No se suprime la validación de puestos/líderes, el backfill de IDs, la protección anti-masacre, el pruning de caché por rango ni los borrados explícitos. No se retiran guardas de protección para cuando se reactive la compactación. Riesgo temporal: mayor ocupación local y posible retención de tombstones antiguos.
- Esta contención no desactiva toda sincronización ni toda lógica de integridad. Las correcciones 190/191 pueden tener causas distintas de compactación; #399/#400 siguen abiertos. No se afirma ahorro medido ni causalidad.
- 49/49 pruebas focalizadas en 8 suites: incluye NotesBackgroundPause409 (3 casos adicionales), DataIntegrityTests con compactación ON explícita y pruebas de retención. La ruta real OFF conserva todos los tombstones, evita el escaneo de outbox y no contabiliza fixes por compactar. Se comprueba que readNoteCard no se llama con registros ordinarios, y que metadata existente se conserva con clientes antiguos y revisiones remotas.
- Primera suite general: 7913/7914; único fallo LoanHistoryPanel.test.js: rango 3M con fechas fijas de septiembre y fecha actual diciembre. Reproducido sobre main 6eb486e4 sin hotfix (6/7 en esa suite). No es regresión de notas. Registrar estabilización temporal de fixture separadamente.

## Verificación
- Jest: NotesCenterPause409, NotesCenterCards, NotesIntegrity, ScopedNotesAndCatalogCards, NotesCenterTests: 5/5 suites, 20/20 tests. Prueba OFF real, ON simulado solo en pruebas. Archivo/pin/trash/restaurar/deshacer y carga histórica no causan guardado/lectura; merge conserva horas y metadatos de nota.
- CHROMIUM_PATH=/snap/bin/chromium npm run test:voice-actions: 320/390/1440 px, OFF y ON (6 escenarios); sin solicitudes externas de negocio. OFF no crea escrituras extra por abrir centro, nota y abono preexistentes conservados. ON conserva cobertura previa de gestos, acciones y undo. El servidor local de pruebas sustituye el módulo de flag solo en escenarios ON.
- npm run build; npm run sw:precache; npm run test:release (verificar tras el hook de commit).
- No conexión a Firestore producción, no migración, no borrado, no manipulación de outbox, ni cambio de reglas.

## Reversión y seguimiento
Reactivar cada constante por separado mediante PR revisado, no habilitar automáticamente las tres y regenerar versión/cache; actualizar los criterios del test OFF una vez autorizada reactivación. No volver a una versión antigua que desconozca noteCard. Antes de reactivar: resultados de #399/#400, verificación de convergencia y análisis comparativo del consumo. Medir la versión candidata frente a 1.7.161; si no baja el consumo, mantener la investigación y no culpar al Centro de notas.
