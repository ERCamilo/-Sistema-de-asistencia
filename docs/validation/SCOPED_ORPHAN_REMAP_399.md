# F04 fase 2a — proteger remapeo de puestos históricos por obra
Base apilada bdd29609 (#413). No cambia confirmaciones, orden de guardado, marcas de tiempo, reglas de Firebase, notas ni datos de producción.

## Rojo → verde
8 fallos de 17 pruebas iniciales: equivalencia global por slug asignaba la primera obra, descartaba referencias sin candidato o elegía entre duplicados. Se exige una única coincidencia de nombre dentro de la obra explícita de la asistencia; no se infiere propietario por obra activa/default. Si existen candidatos sin propietario, duplicados del mismo proyecto, ausencia de coincidencia o propiedad desconocida, se conserva el ID original y las horas; se registra protección (no corrección). Las referencias con ID ya presente quedan intactas incluso si hay una discrepancia de obra: reconciliación explícita, no traslado automático.
En catálogo completamente legacy sin ámbito ni obra explícita, se mantiene el remapeo de coincidencia única y la limpieza histórica sin candidato (riesgo pendiente), pero no se elige entre duplicados. En catálogo multiobra, incluso con flag OFF, la propiedad explícita protege. El guard anti-masacre sigue contando referencias sin equivalencia; puede bloquear también remapeos seguros en un lote sospechoso, de forma conservadora.

## Validación
82/82 pruebas focalizadas en seis suites. Incluye ambos órdenes de catálogo, casos sin candidato, sin dueño, duplicados, protección masiva, horas mixtas, notas y card, segunda ronda sin mutación. Tests de caracterización del #413 siguen en su commit original; en esta rama se convierte el caso de colisión en prueba de regresión. La reproducción del merge remoto que reintroduce referencias continúa pasando como caracterización de un defecto pendiente.
## Límites / siguiente etapa
Coincidencia de nombre dentro de obra es heurística local, no equivalencia demostrada por catálogo remoto o alias canónico; sigue pendiente resolver autoridad/alias. No corrige posición ya existente de otra obra, positionAssignments ni referencia salarial/empleado ausente. Mantener pendientes en reconciliación y no prometer reparación completa. Próxima fase: persistencia granular por fecha, concurrencia y LWW; evitar sellar datos históricos sobre una edición posterior, comparar con #361/#362/#397. Validar consumidores de nómina con referencias preservadas y catálogos parciales antes de merge.

## Revisión doble ciega 2026-12-03 (04d4fa49 APPROVED)
- Se incorpora el nuevo #413 07947fef. Retención separada de rondas de reparación y solo-guard (12 de cada tipo); guard-uncertain-position ya no expulsa muestras de reparación.
- Se reutiliza el resultado de resolveLegacyPosition en la rama selectedPosition. Se recortan espacios de propietarios solo al comparar; no se modifica projectId almacenado.
- Cinco pruebas adicionales: emisión directa de protección sin muestra ni reparación, default no nulo que no atribuye dueño histórico, duplicados legacy sin scope, ausencia de candidato legacy (paridad), normalización de espacios. Una roja antes del arreglo; 150/150 focalizadas en 11 suites.
- Se mantiene pendiente la convergencia remota y validar consumidores de nómina/autoridad de catálogo. No se cambia la sincronización ni se activa el Centro de notas.

- CI de fa042007 bloqueado antes de Jest por sello de caché igual al nuevo #413; se regenera el par SW/BuildInfo y se verifica explícitamente contra la base apilada.

## Integración con main y consumidores de nómina — 2026-12-04
Base actualizada a main 30976c43 (1.7.168); release candidata 1.7.169, historial anterior intacto. Dos regresiones independientes rojas (17 PASS / 2 FAIL) mostraron que remapear el ID por nombre dentro de la misma obra podía desvincular positionAssignments[legacyId], dejando de usar los términos registrados en nómina. Se preserva el ID histórico con snapshot schemaVersion 1 en ámbito explícito/multiobra, sin copiar el snapshot a otro puesto ni inferir el pagador. Ambos casos (positionHours y selectedPosition) comprueban integridad del registro y cálculo bruto 1375, tarifa 125 y pagador histórico, aun cuando el candidato actual tenga tarifa 250 y otro líder. Después: 139/139 pruebas focales en 8 suites, incluyendo nómina por obra, cierre, atribución y diagnóstico.

Límites: referencias sin snapshot salarial ni puesto autoritativo no permiten determinar un salario fiable; los consumidores actuales pueden omitirlas del cálculo. No inventar tarifas ni cerrar esa brecha con remapeo ambiguo. Falta tratar esas incidencias explícitamente antes de certificar una nómina afectada, y validar autoridad/alias, convergencia remota, y conservación de catálogos/salarios del #361/#362. La limpieza legacy sin ámbito se mantiene como deuda previa. No afirmar que esta fase certifica toda nómina o sincronización.
