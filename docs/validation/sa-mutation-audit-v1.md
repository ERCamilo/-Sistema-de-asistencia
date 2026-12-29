# SA: historial de ediciones (fase de captura)

Parte del contrato de auditoría entre SA, Mini y Revisiones (EPS32-Asistencia #69).

## Qué queda registrado

- Edición local que efectivamente llega a IndexedDB: alta, modificación de normales/extras, ausencia explícita y retirada de marca. Distingue `unmarked` de `absent`; la suma usa el desglose por puesto si existe.
- Importar desde Mini/WhatsApp/Excel de Revisiones: registra la acción del **editor de SA que acepta** la importación, no atribuye la jornada al usuario de Mini que la envió.
- Alta, edición del nombre/ficha, pausa/reactivación y cambios en puestos y líder operativo configurado de un empleado; incluye aceptación explícita del personal recibido desde Mini (solo si cambia el empleado).
- Identidad del usuario de Firebase, nombre no email, identificador de instalación aleatorio persistente. SA main no dispone de alias de instalación; por ello `device.alias` es nulo. No se usa la sesión de otra persona para rellenar identidades antiguas.
- No se copian salarios, notas de libre texto, correos, teléfonos, préstamos, fotos, historial de nómina ni otros datos financieros. Solo campos permitidos en el contrato.

La cola local `saAuditOutbox` se añade en IndexedDB v23, separada de los registros de asistencia y de la nube de SA. El evento y la fila de negocio se escriben en la **misma transacción**. Un rollback no emite histórico; las escrituras remotas/recargas/restauraciones no se marcan como ediciones locales. Si varias interacciones cambian la misma fila antes del guardado, registra el antes durable y el resultado finalmente comprometido, no pulsaciones provisionales.

Se exige usuario autenticado, obra activa resuelta y coincidencia exacta con la fila; si el registro previo pertenece a otra obra no se copia su información. El alcance sin Multiobra y los datos sin sesión identificable no generan entradas atribuidas. Los traslados/reparaciones entre obras requieren una semántica de autorización y registros por ambos destinos explícitos; no se presentan como edición normal. El botón de borrar datos locales explícitamente limpia el almacenamiento junto al resto de datos.

## Integración remota (pendiente de activar, deliberadamente)

Main aún no tiene cliente de `sa-api` ni la vinculación de obra de Conexiones; existen en `pre-produccion` (`SaApiClient.js` y `SaLinkReview.js` en el commit 6d9ef339). No se adivina el destino ni se añade una llamada a producción.

Cuando ese módulo de conexiones se incorpore, el adaptador `flushSaAuditOutbox({ dbService: indexedDBService, api: saApiClient, projectId: activeLocalId, getUser: () => auth.currentUser })` puede ejecutarse después de comprobar el vínculo y bajo una política de reintentos acotada. Consulta solo [UID, obra local, destino aprobado] y exige un vínculo de origen explícito y un único destino. Por diseño, los eventos capturados en main no tienen todavía destino remoto. La futura interfaz deberá mostrar filas y destino y pedir autorización explícita antes de invocar `approveSaAuditBinding` con IDs seleccionados. Los eventos ya asociados no se reasignan si el vínculo cambia; los eventos nuevos podrán fijar el destino verificado al capturarse, pasando el proveedor de vínculo a `configureSaAuditIdentity`. Usa `api.me()`, `api.request('append_audit_events', {sa_project_id,events})` y espera `data.accepted` (el cliente devuelve data). El servidor debe confirmar el permiso y la equivalencia de fichas. Solamente elimina identificadores devueltos en esa respuesta; nunca elimina otros IDs ni envía con otro UID. Cliente viejo/ausencia de red conserva eventos; cada envío tiene hasta 50 eventos.

No se activa automáticamente en este PR: primero deben estar disponibles el contrato de auditoría backend, la vinculación de obra y las equivalencias verificadas. Las pruebas del adaptador usan un API y cuenta ficticios; no envían datos reales.
