# Conexiones de la obra

En **Ajustes → General → Conexiones** puedes vincular la obra abierta en Sistema de Asistencia (SA) con una obra en Supabase. También puedes consultar la asistencia revisada, gestionar encargados de Mini y guardar copias privadas. La conexión es manual. Abrir la pantalla o comparar fichas no actualiza los datos.

## Vincular una obra existente

1. Confirma la obra activa en **General → Empresa y proyecto** e inicia sesión con la cuenta de Google que administra sus datos.
2. En **Conexiones → Conectar con Supabase**, elige **Obra existente**. Comprueba el nombre, la empresa y tu rol. Si no aparece, solicita acceso con una invitación de Revisiones por enlace o QR.
3. Pulsa **Comparar personal**. Revisa las posibles coincidencias. Si dos fichas representan a la misma persona, elige su ficha de destino. Un nombre parecido por sí solo nunca confirma la identidad.
4. Como administrador, pulsa **Vincular sin publicar**. Para validar el vínculo se comprueban los identificadores y números de ficha. Se guardan el vínculo y las equivalencias elegidas. La obra conserva su nombre, sus tarjetas y sus datos.
5. Si corresponde que otra persona revise la vinculación, envía una **solicitud a Revisiones**. Esta opción sí envía el personal para revisión. Cuando se aprueba, se aplican las fichas. Si el destino cambió durante la espera, rechaza la solicitud desactualizada y vuelve a comparar en SA.

Una obra ya vinculada se abre directamente en su panel. **Crear obra** registra una obra vacía para el proyecto activo cuando la cuenta tiene permiso.

## Actualizar datos desde SA

Pulsa **Actualizar obra**, marca los bloques deseados y revisa el resumen. Para aplicar el envío pulsa **Confirmar actualización**. Si una comprobación falla, se cancela la operación completa.

- **Personal, puestos y líderes** incluye números, nombres, estado, asignaciones, días de trabajo y líderes de trabajo y pago. Se conservan los empleados que solo estén en Supabase.
- **Horario y calendario** incluye jornada de trabajo, feriados, horarios especiales, período de pago y reglas de nómina.
- **Cierres de nómina** incluye el estado vigente de cada período, también las anulaciones.
- **Nombre de la obra** permite al administrador cambiar el nombre en Supabase cuando difiere del de SA.
- **Sueldos y préstamos** requieren permisos de administrador y están desmarcados al abrir. Incluyen tarifas por hora y día, capital e interés pendientes, pagos acumulados, estado y nota del préstamo. Los datos financieros se guardan en tablas privadas. Omitir un préstamo conserva su registro.

Si aparece **Solo lectura**, puedes comparar fichas. Hace falta actualizar el servidor de Conexiones para guardar el vínculo o los cambios. Si Revisiones no responde y eres propietario, SA puede mostrar una comparación limitada a nombres y números. El aviso indica cuándo se excluyen los puestos y el estado del personal.

## Recibir asistencia

En **Recibir asistencia revisada** elige las fechas y pulsa **Consultar días**. Se comparan las jornadas revisadas con el historial de SA. Los períodos cerrados, las fichas sin identificar y las horas sin aprobar quedan protegidos. Una ausencia explícita sí puede importarse.

Por ejemplo, Ana tiene 8 horas de albañilería en SA y 8 horas de carpintería aprobadas en Revisiones. Aunque el total coincide, SA muestra la diferencia de puesto. Puedes conservar la jornada de SA, usar la revisada o dejarla pendiente. Si falta un reparto válido, confirma el puesto asignado al que corresponden las horas. Las referencias de Mini ayudan a identificarlo.

Busca por nombre o número de ficha y usa **Mostrar → Por decidir** para ver las diferencias de un día o de todo el período. Puedes deshacer cada elección antes de guardar. El aviso de extras sin autorizar permite localizar esas jornadas. Por defecto, **Todas como normales** suma solo las extras autorizadas. Por ejemplo, 8 horas y 3 extras pasan a 11 normales sin recargo. Con **Separar extras** se conserva el desglose. Si coinciden los totales y los puestos son compatibles, se conserva el reparto válido de SA. Dos ceros no generan cambios. Si una ficha estaba activa y tiene asistencia en SA pero falta la jornada en la consulta, aparece en **Jornadas → Mostrar → Sin marca recibida**, incluso cuando no se recibe ninguna fila para esa fecha. Elige **SA** para conservar las horas o **Marcar ausencia · 0 h** para sustituirlas al importar. Si la revisión aún no termina, pulsa **Dejar pendiente**. La API también omite decisiones pendientes o con un cálculo posterior. Las fechas cerradas siguen protegidas.

### Repartir horas en la tabla de puestos

Si la pantalla se siente lenta, tras consultar abre **Cambiar fechas y diagnóstico → Medir rendimiento · 10 s**. Mantén la pestaña visible. Para comprobar el reposo, espera sin tocar nada. Luego puedes repetir la prueba mientras eliges puestos. La medición muestra la versión, las pausas y los cambios del modal. Las tareas largas corresponden a toda la página cuando el navegador permite medirlas. El informe se queda en pantalla y no contiene datos del personal.

Entra en **Puestos** y elige una ficha por nombre o número. Si una persona tiene varias fechas con puestos por decidir, la tabla se abre al consultar. Cada fila corresponde a una fecha. La tarjeta seleccionada toma el color y el icono del puesto y muestra las horas asignadas. Las demás quedan atenuadas. **HE** significa horas extra autorizadas.

1. Pulsa una tarjeta para asignar todas las horas del día a ese puesto. Pulsa de nuevo para quitar la elección.
2. Para asignar varias fechas, pulsa la flecha del encabezado del puesto. **Pendientes** respeta las elecciones anteriores. También puedes marcar fechas específicas o elegir **Todas**. Si vas a reemplazar decisiones, revisa la lista de fechas antes de aceptar. **Desmarcar todas** borra elecciones de la ficha en la vista de trabajo.
3. Toca el total de horas para repartirlo. Pulsa **Plomero · Todo** para asignar la jornada completa a ese puesto y confirma el reparto. Con **Separar extras**, para una jornada de 8 horas y 1 extra, puedes poner 3 horas de ayudante y 5 de plomero, más 1 extra de plomero. El editor admite decimales, reparto en partes iguales, controles deslizantes y copiar un reparto anterior con totales compatibles. Confirma cuando cuadren los dos totales.
4. Usa el lápiz para corregir la asistencia manualmente y **⇄** para comparar con SA. Las diferencias de horas o de un reparto ya aprobado requieren una decisión individual. Una línea discontinua señala una sugerencia de Mini o del historial de la misma obra. Solo se aplica si la aceptas.

El pie de la tabla suma las horas asignadas por puesto. Los administradores pueden consultar la **estimación del impacto en nómina** de las jornadas elegidas en la tabla, antes de descuentos, préstamos y bonos. **Historial** permite deshacer o rehacer hasta 100 cambios de la consulta actual, incluidas las acciones en grupo.

### Confirmar días y retomar el trabajo

En **Días**, pulsa **Confirmar** en las fechas resueltas o **Confirmar resueltos**. Una fecha necesita al menos una jornada lista y ninguna diferencia pendiente ni bloqueo entre las jornadas recibidas. La confirmación solo cubre lo que ya envió Revisiones. No cierra la nómina ni da por recibidas las fichas pendientes en el servidor.

- En **Revisar confirmadas** se incluyen únicamente las fechas confirmadas. Si editas una decisión se reabre ese día. Vuelve a confirmarlo para incluirlo. Si cambió una jornada o apareció un cierre en un día seleccionado, SA detiene la importación.
- Antes de confirmar fechas también puedes usar **Revisar importación** para incluir todas las jornadas listas, incluso si el filtro actual oculta algunas. **Ver jornadas incluidas** muestra el detalle exacto antes de pulsar **Importar**. Las jornadas pendientes y las conservadas en SA quedan fuera.
- SA guarda las elecciones y las fechas confirmadas en el navegador, separadas por cuenta y obra. Espera a ver **Guardado en este equipo**. Para seguir más tarde, pulsa **Retomar borrador** o consulta las mismas fechas. Si cambió una jornada se descarta su elección y se reabre la fecha. El historial de deshacer se reinicia al volver a consultar o importar.
- Para cambiar de equipo, entra en **Borrador → Consultar Supabase → Guardar en Supabase**. En el otro equipo, abre las mismas fechas con la misma cuenta y elige **Recuperar copia**. Cada reemplazo pide confirmación. **Eliminar copia** afecta solo a las fechas consultadas en Supabase. La copia contiene decisiones, puestos, horas editadas y referencias de comprobación. Los nombres, sueldos y notas quedan fuera. El borrador local funciona aunque el servidor todavía no admita esta opción.

Solo **Importar** escribe las asistencias en SA. Si confirmaste un puesto para una jornada sin reparto, SA recuerda la elección para esa revisión. Si cambian las horas, el puesto o la revisión, SA volverá a comparar los datos. Los cierres siempre tienen prioridad.

### Cómo elegir una jornada

- Si solo cambia la nota, SA conserva el registro y agrega cada texto nuevo con numeración. Por ejemplo, `* Nota-1: Revisado desde Planilla`. Estas jornadas aparecen en el resumen sin volver a sumar sus horas.
- Si la jornada fue eliminada en SA y Revisiones aporta una jornada válida con el puesto resuelto, se selecciona automáticamente. El resumen indica cuántas jornadas se restaurarán al pulsar **Importar**.
- Si SA tiene cero horas normales y extras, se toma la jornada revisada con puesto válido. Si SA tiene horas y Revisiones trae cero o cantidades distintas, pulsa la tarjeta azul de SA o la verde de Revisiones. Una jornada a cero en Revisiones se presenta como ausencia al compararla con una existente.
- Si falta el puesto, pulsa su tarjeta para asignarle todas las horas o elige **Repartir horas**. Para 8 horas puedes indicar 3 de ayudante y 5 de plomero. En **Separar extras** hay una columna para las extras autorizadas.
- **Dejar pendiente** marca la jornada con un reloj durante la consulta. No escribe en SA. **Modificar asistencia** permite ajustar horas o marcar una ausencia y agrega una nota al importar. La mano identifica la edición en la comparación.
- **Confirmar** acepta el reparto o la edición en la vista previa. Solo **Importar** guarda en SA.

## Copia completa

**Mis copias privadas** guarda el archivo JSON de todas las obras en tu cuenta. Puedes recuperar una versión con el asistente habitual. Esta opción es independiente de la obra vinculada y de la sincronización normal de SA con Firebase.

La copia incluye el historial de asistencia guardado en el equipo, incluso los meses que no tienes abiertos. Si faltan días que solo están en Firebase, sincronízalos antes de preparar la copia. Puedes descargar el mismo archivo para conservarlo también en el equipo. Supabase admite hasta 32 MiB por copia.

## Validación técnica

El servidor necesita la migración `sa_conexiones_obra` y las operaciones `inspect_connection` y `save_connection` de [sa-api](https://github.com/ERCamilo/EPS32-Asistencia/pull/68). La copia opcional de borradores requiere la migración `20261226045200_sa_borradores_conciliacion` y las acciones `get_review_draft` y `save_review_draft` de [sa-api #74](https://github.com/ERCamilo/EPS32-Asistencia/pull/74). La sesión utiliza el token de Firebase. La aplicación no necesita una clave de servicio de Supabase.

Para probar el flujo con datos ficticios ejecuta `npm run build` y luego `node scripts/check-sa-connections.cjs`. Define `CHROMIUM_PATH` si Chromium no se encuentra en `/usr/bin/chromium`. La prueba ejecuta la interfaz con IndexedDB y respuestas HTTP de prueba, y bloquea las solicitudes externas.
