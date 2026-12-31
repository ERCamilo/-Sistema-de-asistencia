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

Primero se observan candidatos por kind. Un único readwrite sobre
mainSyncOutbox revalida la copia completa de cada candidato, añade una entrada
nueva y retira únicamente filas observadas que siguen intactas. Una fila
concurrente distinta se conserva. Una intención concurrente idéntica (incluido
recibo) solo se omite si es inequívocamente la última de TODA la cola
(cursor de clave primaria numérica sin cargar payload ajeno); si hay una
operación intermedia de cualquier tipo o claves mixtas, se conserva. Se espera el commit, no el éxito individual del add/delete. Un
aborto, error, plan inválido o invalidación por purga explícita/adopción
revierte el conjunto. La autenticación conserva el propietario estampado
al iniciar la operación (#511): cambiar de cuenta impide drenar la antigua,
pero no descarta automáticamente su intención local.

Usa el índice V23 existente si su definición es canónica; full scan exacto
si falta o está mal definido. Si la clave primaria es incompatible se
rechaza la escritura sin tocar la cola, no se intenta retirar por una
clave lógica no verificable. Las lecturas legacy del #566 siguen intactas.

Se conservan los predicados por dueño, fecha, scope, source ownership-repair,
protectedIds, estado y closureId. delete deduplica únicamente el mismo efecto por dueño/entidad/id/esquema/
fecha de borrado/destino de fusión), y solo si la fila global inmediatamente
anterior tiene clave numérica. Los diferentes tombstones y los borrados
duros, incluso los efectos idénticos separados por otra operación, se conservan
en orden; no inventamos cuál gana. No consolida
loanLedger, payrollClosureBundle, payrollRecoveredClosure ni registros de
reparación independientes. No cambia el esquema, formato, compresión, lógica
de nómina, ni el contrato de red/flush.

## Validación sintética

- 7/7 repros rojos antes del primer cambio. Endgame R1 encontró tres
  regresiones adicionales frente a main: tombstones distintos, snapshots
  concurrentes de asistencia y fichas con ediciones distintas se perdían.
  R2 confirmó regresiones adicionales ABA (ajustes, asistencia, delete) y
  recreación después de borrado intercalado entre tipos. Se limita el dedup
  a la última fila global inequívoca. Ahora 27 pruebas nuevas verdes conservan intenciones distintas, deduplican
  idénticas, preservan recibos, rechazan plan inválido, verifican cambios
  in-place y rollback/legacy/purga/ACK.
- Pruebas reales IndexedDB mediante fake-indexeddb: conexiones independientes,
  igualdad profunda, owner, reparación, dead, IDs protegidos, fallback.
- Chromium nativo, origen loopback y perfil nuevo: 2 pestañas, 6 rondas de
  consolidación simultánea de intenciones idénticas, tombstone íntegro; con claves mixtas no se deduplica por orden incierto.
  En perfil limpio solo numérico se conserva una fila por tipo/identidad; un barrier tras la observación separada prueba dos
  jornadas no equivalentes y ambos recibos intactos.
  Abortando el delete dentro de la transacción se recuperó la cola exacta tras
  recargar la otra pestaña. Todos los 13 bundles de nómina (14,615,088 bytes
  JSON) sin cambios. No se contactó Firebase.
- Medición inicial: lectura full 52.4 ms frente a indexada 0.7 ms; coalescing
  atómico mediana 1.6 ms, p95 17.3 ms. El valor p95 es variable y no se presenta
  como mejora frente al #566 (1.7 ms mediana; 2.5 ms p95 en su juez final).
  Mediciones históricas de la primera implementación: 55.6 → 0.8 ms lectura, 1.5 ms mediana coalescing. Tras Endgame R1 y la observación/revalidación conservadora: 49.8 → 0.7 ms lectura; atomic coalescing 2.2 ms mediana, p95 17.9 ms. R3: 52.1 → 0.7 ms lectura; coalescing 2.2 ms mediana y 20 ms p95.
  Solo mide operaciones locales en el equipo de prueba.

## Límites explícitos

No convierte en atómico guardar los datos de negocio y encolar la intención
en todos los módulos (#463), ni convierte el ACK de Firebase en una transacción
local+remota. Tareas de red ya en vuelo, cambios conflictivos de distintos
dispositivos, y el protocolo completo de reemplazo cross-tab son problemas
separados. Pestañas con versiones antiguas todavía pueden utilizar la
secuencia previa: cerrar/actualizar las demás pestañas cuando se publique. No garantiza que un snapshot secuencial obsoleto incluya toda edición
previa (limitación histórica). Se conservan los candidatos concurrentes
no equivalentes; un rediseño de merge semántico está fuera de alcance. No se afirma integridad transaccional fuera de
esta cola ni se introduce una migración.

## Reproducir
```sh
npm test -- --runInBand js/tests/MainQueueAtomic568.test.js js/tests/MainQueueIndex527.test.js
CHROMIUM_PATH=/snap/bin/chromium node scripts/check-main-queue-index-527.cjs
```

**Tradeoff explícito:** algunas solicitudes equivalentes permanecen repetidas si la cola contiene claves no numéricas o escrituras intermedias. Es preferible a descartar una intención posterior. No se garantiza deduplicación universal.
