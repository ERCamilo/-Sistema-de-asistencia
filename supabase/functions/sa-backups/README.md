# Copias JSON privadas de SA

La copia corresponde al archivo local, con todas las obras que incluye el exportador. No equivale a una copia del servidor, de Firebase Storage ni de los archivos binarios de recibos y fotos. Caja chica contiene los movimientos disponibles localmente. SA muestra una advertencia cuando no ha verificado su cobertura remota.

El archivo incluye los meses de asistencia que siguen en IndexedDB aunque ya se hayan liberado de la memoria. La exportación conserva los cambios recientes, las notas y las marcas de borrado. Si faltan meses que solo están en Firebase, hay que sincronizarlos antes de preparar la copia. El límite por archivo es de 32 MiB.

## Separación de responsabilidades

- El generador de SA sigue ofreciendo la descarga local sin sesión. Un destino opcional recibe el archivo serializado mediante saveFile. La biblioteca solo requiere las operaciones save, list y read del proveedor de archivos.
- El motor de sincronización de registros continúa en Firebase. El proveedor de archivos puede cambiar independientemente de ese motor. Esta función no invoca la publicación operativa ni financiera.
- El servidor comprueba el token de Firebase con Google, exige cuenta de Google verificada y deriva el directorio de su UID. El navegador nunca recibe la clave de servicio. No añadir políticas públicas de Storage.
- El nombre incluye el instante del servidor y SHA-256 del archivo. Se comprueba al guardar y al recuperar. Una versión nueva no sustituye a las anteriores. No hay eliminación automática. Vigilar el consumo de almacenamiento y contemplar la eliminación de estos archivos en las solicitudes de baja de cuenta.
- La restauración pasa por el asistente habitual, que puede ofrecer operaciones sobre Firebase. Descargar o abrir la biblioteca no ejecuta esa restauración.

## Verificación

Ejecutar node scripts/check-sa-backups.mjs y CHROMIUM_PATH=/usr/bin/chromium node scripts/check-backup-library.cjs.
Para una prueba de aceptación usar una cuenta de prueba y datos sintéticos. Preparar una copia y descargarla antes de guardarla. Guardar y volver a descargar desde el historial, comparar los archivos byte a byte y abrir Restaurar para comprobar el resumen sin aplicar los cambios. Confirmar con una segunda cuenta que no se lista la primera copia.
