# Consolidación atómica local (#568)

## Caso demostrado

Base exacta PR #566, 38edc212ea1d9f4f19955c9e4adebbdd99458d23.
El método anterior leía las filas, insertaba la nueva versión y luego retiraba
las anteriores en transacciones separadas. Siete pruebas sintéticas rojas:
dos operaciones concurrentes del mismo tipo/identidad/alcance dejaban dos
entradas pending (mirror, daily, entities, settings, payrollClosure, delete);
al abortar la retirada de la versión vieja, el llamador recibía éxito aunque
quedaran ambas versiones. No hay evidencia de pérdida histórica en producción.

## Alcance

Un único readwrite sobre mainSyncOutbox selecciona por kind, calcula el mismo
plan, añade una entrada nueva y retira solo las filas pertenecientes a esa
lectura. Se espera el commit, no el éxito individual del add/delete. Un
aborto, error, plan inválido o invalidación por purga explícita/adopción
revierte el conjunto. La autenticación conserva el propietario estampado
al iniciar la operación (#511): cambiar de cuenta impide drenar la antigua,
pero no descarta automáticamente su intención local.

Usa el índice V23 existente si su definición es canónica; full scan exacto
si falta o está mal definido. Si la clave primaria es incompatible se
rechaza la escritura sin tocar la cola, no se intenta retirar por una
clave lógica no verificable. Las lecturas legacy del #566 siguen intactas.

Se conservan los predicados por dueño, fecha, scope, source ownership-repair,
protectedIds, estado y closureId. delete conserva su deduplicación existente
por dueño/entidad/id (no decide entre diferentes tombstones). No consolida
loanLedger, payrollClosureBundle, payrollRecoveredClosure ni registros de
reparación independientes. No cambia el esquema, formato, compresión, lógica
de nómina, ni el contrato de red/flush.

## Validación sintética

- 7/7 repros rojos antes del cambio; 12 pruebas focales verdes después:
  concurrencia de seis tipos, abortar retiro y add, invalidación de purga,
  error remoto tardío de una fila sustituida, rechazo de plan inválido y preservación de un almacén legado con clave no canónica.
- Pruebas reales IndexedDB mediante fake-indexeddb: conexiones independientes,
  igualdad profunda, owner, reparación, dead, IDs protegidos, fallback.
- Chromium nativo, origen loopback y perfil nuevo: 2 pestañas, 6 rondas de
  consolidación simultánea, una fila por tipo/identidad, tombstone íntegro.
  Abortando el delete dentro de la transacción se recuperó la cola exacta tras
  recargar la otra pestaña. Todos los 13 bundles de nómina (14,615,088 bytes
  JSON) sin cambios. No se contactó Firebase.
- Medición inicial: lectura full 52.4 ms frente a indexada 0.7 ms; coalescing
  atómico mediana 1.6 ms, p95 17.3 ms. El valor p95 es variable y no se presenta
  como mejora frente al #566 (1.7 ms mediana; 2.5 ms p95 en su juez final).
  Segunda ejecución: 55.6 → 0.8 ms lectura; mediana coalescing 1.5 ms, p95 13.8 ms durante la batería Jest. Solo mide operaciones locales en el equipo de prueba.

## Límites explícitos

No convierte en atómico guardar los datos de negocio y encolar la intención
en todos los módulos (#463), ni convierte el ACK de Firebase en una transacción
local+remota. Tareas de red ya en vuelo, cambios conflictivos de distintos
dispositivos, y el protocolo completo de reemplazo cross-tab son problemas
separados. Pestañas con versiones antiguas todavía pueden utilizar la
secuencia previa: cerrar/actualizar las demás pestañas cuando se publique. No
garantiza que el último snapshot encolado por dos dispositivos sea la edición
humana cronológicamente más reciente; conserva la semántica original de
reemplazo por orden de cola. No se afirma integridad transaccional fuera de
esta cola ni se introduce una migración.

## Reproducir
```sh
npm test -- --runInBand js/tests/MainQueueAtomic568.test.js js/tests/MainQueueIndex527.test.js
CHROMIUM_PATH=/snap/bin/chromium node scripts/check-main-queue-index-527.cjs
```
