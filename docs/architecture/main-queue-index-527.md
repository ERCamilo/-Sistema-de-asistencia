# #527 — consultas dirigidas de cola, sin compactación

Este PR independiente de main 1.7.257 no integra #564, #565 ni cambios
financieros de otras ramas. No cambia los datos, schema V23, almacenamiento
de huellas, CPU de codec, Firebase ni formato de respaldos. No migra datos.
El objetivo es evitar leer todos los paquetes grandes para buscar operaciones
de otro tipo, beneficio que se puede obtener sin esperar la compactación.

IndexedDB ya crea los índices kind y status en mainSyncOutbox. La lectura
exacta de uno o varios valores usa una transacción readonly, combina resultados
en orden de clave primaria, filtra exactamente, y rechaza error/aborto en vez
de presentar una cola vacía. Si una BD histórica carece de un índice o conserva un índice de nombre correcto pero definición/keyPath incorrectos (o un almacén con clave primaria no canónica), se
recurre a la lectura entera filtrada. Los aliases, owner stamps, repair tags,
protected IDs, revocación de eliminaciones, y las reglas de coalescing se
mantienen. El flush y reintento de dead entries siguen leyendo las filas
completas y no cambian. No hay cache de payload ni nuevo índice.

Consumidores: enqueueMirror, enqueueDaily, enqueueEntities, enqueueSettings,
enqueuePayrollClosure, enqueueDelete, getUnconfirmedDailyDateKeys, pendingCount,
deadCount y unassignedCount. No cambia el historial de nómina, cierres,
cálculo ni escritura atómica. Las consultas de estado pueden leer todos los
paquetes de ese estado; no se afirma velocidad de payloads que sí necesitan
leerse. Mocks sin el método nuevo conservan fallback.

## Reproducir
- `npm test -- --runInBand js/tests/MainQueueIndex527.test.js`
- `CHROMIUM_PATH=/snap/bin/chromium node scripts/check-main-queue-index-527.cjs`

Native V23: perfil y origen loopback aislados, no datos reales, sin conexión
Firebase. Genera 88 empleados ficticios, 12 cierres (6 períodos × 2 obras),
13 paquetes pendientes/dead, 14,615,088 bytes JSON. Alterna 16 iteraciones
de lectura/coalescing daily por modo, fallback anterior (full scan filtrada)
versus índice en la aplicación real. Comparación de la misma fixture, no
universalizable; no mide red, UI, almacenamiento físico ni tiempo total de
guardar en toda la app.

| Operación local | Full scan mediana / p95 | Índice mediana / p95 |
| --- | ---: | ---: |
| Leer operaciones daily | 50.3 / 60.1 ms | 0.8 / 0.9 ms |
| Coalescing real enqueueDaily | 55.1 / 66.9 ms | 1.6 / 1.9 ms |

Fila daily final idéntica por fecha; hash de todos los paquetes ajenos a daily
exactamente igual, recarga completa exacta en Chromium. A2, no prometer el
mismo tiempo en otros dispositivos. Esto no reduce bytes de almacenamiento:
evita lectura/copias/deserialización de registros innecesarios.

Tests conservan dueño A/B y sin dueño, registro repair, dead, protected IDs,
fechas pendientes, versión V23, orden de claves mixtas, abortos/fallback (incluso índices heredados mal definidos),
rechazo antes de una escritura, y flush/requeue completos sin refs internas.

Nota posterior (#568): la medición histórica de coalescing full scan/índice corresponde al PR #566. El script actual mide la consolidación atómica por índice y además comprueba dos pestañas y rollback; no presenta el cambio de modo de lectura como si alterara el camino de escritura. Véase [la nota de consolidación](main-queue-atomic-568.md).
