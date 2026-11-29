# #381 / #361 — Conservación sin republicación: auditoría independiente

Fecha: 2026-11-28. Base main: `0aa0b5a36f01c789d288864e42807a7aa8906c11` (1.7.157). Rama original: `d09b6726062e41598107ef6a1f22c0cfe026c958`. Candidata provisional 1.7.158; NO fusionar.

## Evidencia

- Integración de main: cuatro conflictos de lanzamiento resueltos; no había conflictos de lógica de merges.
- Suite focal: 103/103 PASS (ausencias, empleados, catálogo, MainSyncStore y EntityUploadTracker). Build y release staged PASS.
- Auditoría estricta de #359 copiada temporalmente de `08e4aad5df8a7786bc965262cc295c0ff90e8fc3`, sin modificar sus tests: 23/45 PASS, 22 FAIL, 0 errores de infraestructura, 0 pendientes. Sigue roja. Reporte local a2 `/tmp/sa381-policy-20261128/report.json` (incluye hashes del árbol de trabajo auditado; HEAD todavía era la rama anterior durante el ensayo de merge).
- Tres casos nuevos reproducen que la conservación local puede convertirse en una republicación de personal, puestos y líderes. La prueba ejecuta merges reales, MainSyncStore.enqueueEntities/flush, FirebaseService.saveEntities real y repositorios reales con transporte Firebase e IndexedDB simulados. No se usaron datos reales ni se hicieron llamadas de producción.

## Reproducción roja explícita

    node node_modules/jest/bin/jest.js --runInBand --testMatch '**/audit-tests/deletion-absence/*.audit.test.js'

Los tres casos deben fallar en este candidato. Primero descargan un ID que este dispositivo nunca subió, luego lo omiten del snapshot, conservan el ID localmente y agregan un alta nueva. El alta sí debe subir, pero la copia retenida no. Actualmente se escriben ambas. No se añade un skip ni se invierte la expectativa para simular éxito. El nuevo archivo está fuera del testMatch ordinario: el resultado verde del workflow normal NO certifica este requisito. La auditoría estricta #359 sigue siendo independiente y bloqueante por diseño.

## Siguiente implementación necesaria antes de merge

| Fase | Contrato de seguridad | Evidencia requerida |
| --- | --- | --- |
| 1. Identidad y procedencia | Retención durable por UID, obra/alcance y familia+ID; distinguir alta local de dato remoto antes visto y ausente; no usar timestamps solos como prueba de baja. | Descarga vacía/parcial/caché, cambio de sesión, reinicio y dos pestañas; primer snapshot tras actualización con baseline desconocida. |
| 2. Entrada y persistencia | Registrar retención junto a la copia local antes de liberar publicación; si falla el registro, bloquear la salida afectada sin borrar. No hacer una baja por ausencia. | Interrupción antes/durante transacción, error IndexedDB, replay y reinicio. |
| 3. Salida | Revalidar retenciones al encolar y al drenar: mirror (incluidas cuentas legacy), entities, reanudación, reintentos, escrituras directas de repositorios y bundles de nómina. No convertir un filtrado en un borrado del mirror. Altas explícitas y cambios no afectados siguen sincronizando. | Tres nuevas pruebas rojas → verdes; outbox previo, force/resume, cambio cuenta y subida concurrente. |
| 4. Bajas explícitas | Acordar #362/#363/#364: operación de baja versionada durable, revisión y restauración explícita, política de clientes antiguos. No activar la conservación si esto impide bajas legítimas sin alternativa. | SDK/emulador, dos dispositivos, replay, recuperación y reglas desplegadas. |
| 5. Integridad | Caja chica, referencias/horas y protección financiera pendientes; no sustituir la auditoría completa por los tres casos nuevos. | Auditoría #359 sin fallos, suite completa y revisión de alcance. |

Evitar un parche de solo memoria, bloquear todo el tráfico o quitar IDs de un espejo de reemplazo completo: cualquiera puede generar otro modo de pérdida. No cerrar #361, #360 ni #359 hasta verificar sus criterios.

## Reparación acotada de salida — 2026-11-28

Se conservan los escenarios de la prueba roja original; ahora están en
`js/tests/RetainedRecordsEgress.test.js`, dentro de la suite habitual. El
fixture usa las lecturas reales de cada repositorio y exige que un bloqueo
parcial no se anuncie como éxito total de la entrada entities.

- `ObservedEntityRegistry` registra evidencia de que un ID ya existió como
  documento granular. Una clave local por UID, familia e ID evita reemplazar
  el mapa completo cuando dos pestañas observan distintos registros. El
  namespace por UID y familia sigue la identidad de las rutas actuales de
  Firestore (users/UID/colección/ID); no depende del proyecto activo.
- Los repositorios registran observaciones al cargar/suscribirse y el servicio
  al completar altas granulares. Los merges genéricos no convierten una lista
  inline legacy en evidencia de un documento granular. La evidencia no se
  envía a Firebase, no se elimina ante una ausencia y no lleva datos financieros.
- En el guardado normal granular, los tres repositorios comprueban dentro de
  una transacción si existe el documento. Si falta y ya fue observado, no
  ejecutan el write. Si existe, permiten el merge; para puestos/líderes se
  preservan los valores remotos más recientes en esta ruta. Si es un ID nuevo
  sin evidencia previa, puede guardarse. Se incluye el guardado de empleados
  asociado al bundle de nómina.
- Las altas independientes siguen enviándose. Los IDs bloqueados no se marcan
  como subidos. La entrada de la cola se conserva como dead/revisable, con
  failed-precondition; los fallos de transacción se reintentan sin declarar
  éxito. La UI específica de revisión todavía no está implementada. El badge
  global de sincronización puede seguir reflejando otros writes exitosos.
- La evidencia vive en localStorage y sobrevive a recargas ordinarias del mismo
  origen/navegador. Si una escritura de evidencia falla, el proceso bloquea
  recreaciones no verificables para esa cuenta/familia en memoria. No se
  garantiza evidencia durable si el storage se purga, se llena o se corrompe
  y después se reinicia. No hay todavía un ledger compartido por dispositivos.

### Validación del incremento

- Rojo original: 3/3 escenarios de republicación fallaban.
- Verde: 12/12 en la suite nueva, incluidos los tres casos originales, alta,
  nuevo módulo con mismo storage, aislamiento de UID/familia, cola previa a
  observación, documento presente con valor remoto más reciente, error de red,
  error de storage, primera subida observada, listas legacy, callback de otra
  cuenta y lápidas filtradas de empleados (algunos aspectos se combinan).
- Focal combinado: 250/250, 13 suites. Lint de estado, precache y build PASS
  (507 módulos).
- SDK real con reglas del repo y emulador loopback: 3/3 PASS. Dos clientes
  sintéticos: uno lee el registro, el segundo lo elimina físicamente, el
  primero usa una instancia nueva del repositorio y su mismo storage local;
  verifica que el ID anterior no reaparece y el nuevo se guarda.
  Archivo: `js/tests/emulator/RetainedRecordsEgress.emulator.test.js`.
- Auditoría estricta original #359, sin cambiar sus 45 expectativas:
  23 PASS / 22 FAIL, 0 infraestructura, 0 pendientes.
  Reporte a2: /tmp/sa381-egress-policy-final/report.json (hashes del árbol
  auditado). No declarar la política global verde.

### Límites de esta etapa: NO fusionar

1. No existe evidencia para todos los IDs anteriores a instalar el cambio,
   especialmente si la primera lectura posterior ya los omite; tampoco se
   certificó portabilidad de la evidencia a otro navegador, restauración de
   backup, borrado de almacenamiento, ni sesiones reales concurrentes.
2. Las cuentas legacy con entidades inline, los caminos de reemplazo explícito
   de la nube, la conciliación directa y otras escrituras no protegidas por
   protectObserved requieren su propia revisión. No filtrar arrays inline
   como si fueran documentos independientes.
3. Una lápida existente, las bajas versionadas, replays, recuperación explícita,
   revisión en el receptor, política de clientes antiguos y retención tras
   reinicios requieren #362–#364. Se protege ausencia de documento, no todo
   tipo de baja. No se implementó un mecanismo de liberación de bloqueos.
4. No se corrigieron los demás 22 fallos de #359. En particular, caja chica,
   referencias/horas, revisión receptora y la ruta antigua mergeRemote sin
   protectObserved conservan sus riesgos. Revisar también el aislamiento de
   entradas viejas por cuenta, crecimiento de dead entries, feedback global
   y el costo de transacciones para catálogos grandes.
5. Todos los datos de pruebas fueron ficticios, sin acceso/escrituras en
   Firebase de producción. El candidato continúa en borrador.

Suite general de este incremento: 755/755 suites, 7837/7837 pruebas PASS (175.924 s).
