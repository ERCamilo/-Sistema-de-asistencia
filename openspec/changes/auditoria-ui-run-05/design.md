# Diseño del Run 5

## Navegación

Extraer el render lateral con dependencias explícitas y mantener el registro delegado de acciones. Sincronizar el estado expandido con los submenús identificados y sus elementos visibles. Usar IconSystem para los iconos. Aplicar movimiento reducido al shell. Retirar el selector y la rama clásica del render, ignorar y sanear la preferencia histórica en los límites existentes de configuración. Probar una actualización y restauración con el ajuste clásico activo. El #422 sigue en pausa.

## Asistencia

Extraer el panel con sus colaboradores explícitos. Conservar la delegación de eventos y usar botones nativos separados si una tarjeta contiene otras acciones. Sustituir estilos por clases de estado, posición o estructura y mantener el contraste de los tokens según design.md.

La mutación usa las reglas vigentes de Asistencia. La vista actual actualiza la fila y contadores antes de persistir. La cola debe conservar el último valor bajo cambios rápidos y quedar aislada por proyecto, empleado y fecha. Probar cambios de filtros, switches de fecha/proyecto y persistencia offline. Registrar caída a render completo únicamente cuando cambie la estructura de la lista. Los contadores respetan movimiento reducido.

## Verificación

Medir diario y semanal en Chromium con fixture sintético y throttling CDP 4×. Registrar tamaño de muestra, latencias, frames y condiciones. Verificar teclado y texto al 200% además de axe-core. Registrar los resultados y la trazabilidad en la bitácora por requisito.

## S9 — ventana adaptativa de lista diaria

Candidato experimental: activar solo con >= 240 empleados filtrados, dos columnas, escritorio >= 1024 × 600 y soporte de ResizeObserver y CSS attr() tipado. No se ha determinado el umbral óptimo. La ventana usa pares de tarjetas, un mapa de alturas medidas, estimación mediana inicial, espaciadores con atributos numéricos y un margen de precarga. Los nodos existentes se reutilizan por ID; los nuevos se generan por los renderizadores originales. Los cambios en fechas, filtros, obra o tamaño reinician las medidas. El usuario puede mostrar la lista completa; Tab y navegación de voz garantizan acceso a empleados no montados. En puntero, al salir de la ventana, el foco puede desplazarse a la región estable sin alterar el scroll. En teclado se conserva mediante lista completa. Mantener totales, minimapa y acciones masivas sobre la lista filtrada completa, no sobre la ventana.

### Ajuste posterior a review #488

Separar el contrato visual de la barra general y su versión flotante por selectores específicos. Escuchar el scroll capturado de la lista con un único frame compartido, sin reinterpretar una tarjeta virtual montada como primera ficha global. En móvil, acceso explícito a la lista con foco y margen de scroll. La navegación de fecha prepara el rango de destino antes de publicar selectedDate, compara usuario/obra/vista/fecha y bloquea la edición solo al esperar un rango no cacheado; conserva el loader de arranque. El release de pre-produccion conserva su propio historial y no pretende reconciliar el de main.
