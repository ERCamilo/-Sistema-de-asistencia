# Contención temporal del Centro de notas (#409)
Baseline: main 6eb486e4 (1.7.161); candidato 1.7.162. Relacionado con #395/#399/#400 y PR #384.

## Decisión
Desactivar por compilación el Centro de notas por tarjetas (NOTES_CENTER_CARDS_ENABLED = false). El centro muestra un aviso de pausa, no lista ni solicita historial, no registra gestos ni acciones nuevas. Los handlers de archivo, fijación, papelera, restauración y deshacer también tienen guardas directas. El editor ordinario de notas y las notas rápidas/por voz preexistentes permanecen disponibles. No hay flag remoto ni cambios de datos al arrancar.

No revertir NoteCardState, AttendanceMerge, AttendanceRecordWriter, NotesService, ExportService ni validateDataIntegrity: la compatibilidad con datos ya existentes, revisiones, tombstones y sincronización protege el historial. Por ello esta contención NO deshabilita las rutas de merge/validación de fondo de #384 y no demuestra causalidad ni resolución del consumo de Firebase. #399 debe reproducir y comparar el comportamiento con los mismos datos, incluso sin usar la UI.

## Verificación
- Jest: NotesCenterPause409, NotesCenterCards, NotesIntegrity, ScopedNotesAndCatalogCards, NotesCenterTests: 5/5 suites, 20/20 tests. Prueba OFF real, ON simulado solo en pruebas. Archivo/pin/trash/restaurar/deshacer y carga histórica no causan guardado/lectura; merge conserva horas y metadatos de nota.
- CHROMIUM_PATH=/snap/bin/chromium npm run test:voice-actions: 320/390/1440 px, OFF y ON (6 escenarios); sin solicitudes externas de negocio. OFF no crea escrituras extra por abrir centro, nota y abono preexistentes conservados. ON conserva cobertura previa de gestos, acciones y undo. El servidor local de pruebas sustituye el módulo de flag solo en escenarios ON.
- npm run build; npm run sw:precache; npm run test:release (verificar tras el hook de commit).
- No conexión a Firestore producción, no migración, no borrado, no manipulación de outbox, ni cambio de reglas.

## Reversión y seguimiento
Cambiar la constante a true mediante PR revisado y regenerar versión/cache; actualizar los criterios del test OFF una vez autorizada reactivación. No volver a una versión antigua que desconozca noteCard. Antes de reactivar: resultados de #399/#400, verificación de convergencia y análisis comparativo del consumo. Medir la versión candidata frente a 1.7.161; si no baja el consumo, mantener la investigación y no culpar al Centro de notas.
