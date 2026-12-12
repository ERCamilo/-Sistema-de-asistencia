# Requisitos del Run 5

MUST indica un requisito obligatorio.

- **REQ-5A** El shell MUST usar el módulo SidebarNav y SVG de IconSystem. Personal y Financiero MUST exponer su expansión y su destino por ARIA. El shell MUST respetar movimiento reducido.
- **REQ-5A-MIG** El arranque y la restauración/importación MUST enrutar configuraciones antiguas a la navegación actual y conservar los demás ajustes. La vista, el control de selección y el módulo legacy MUST retirarse.
- **REQ-5B** AttendanceDetailPanel MUST vivir junto a AttendanceUI. Los controles MUST ser operables por teclado y usar SVG y clases con tokens. La extracción MUST conservar las acciones, permisos y cálculos del panel.
- **REQ-5C** Los checks diarios y semanales MUST actualizar el estado de forma optimista, parchear la fila y los contadores y persistir tras paint, incluyendo clics rápidos y datos separados por fecha, empleado y proyecto. Las listas MUST omitir layout fuera de pantalla mediante content-visibility e intrinsic size. Los filtros y totales MUST seguir reflejando los datos visibles.
- **REQ-5D** Chromium MUST verificar los checks y el scroll con más de cien empleados y CPU 4×. La meta de latencia del check es menor de 16 ms. axe-core MUST arrojar cero violaciones AA en Shell y Asistencia a 320, 390 y 1440px y con texto al 200%. MUST pasar la suite, code splitting, lint de estado, precache, build, checks Chromium de CI y el manifiesto de release contra origin/pre-produccion.
- **REQ-5-GUARD** Los cambios MUST respetar SafeHtml, CSP, propiedades explícitas de transición, deuda de estado sin incremento y el límite de 60 líneas por función nueva o modificada. Los hooks y el historial de versiones MUST conservarse.

- **REQ-5C-S9** La vista diaria MUST conservar los empleados, filtros, totales y manejadores originales. Para listas grandes de dos columnas en escritorio con soporte de CSS/ResizeObserver, MAY montar una ventana acotada que mida alturas y conserve el alcance al último empleado. MUST existir un modo de lista completa, activación automática al recorrer por Tab, fallback móvil y de compatibilidad, y restauración de foco ante el desmontaje. La virtualización MUST NOT limitar las operaciones de asistencia al DOM montado ni alterar persistencia.

### REQ-5D-REVIEW — regresiones visuales y navegación de fecha

- La superficie flotante de fecha no tendrá bordes internos permanentes; stepper simétrico con botones de 44px; foco visible y contraste WCAG AA.
- Captura central accesible por hit-test a 320/390px incluso con texto 200%; mini barra retraída no intercepta foco/puntero; acceso directo a lista diaria en móvil.
- Actualizar controles compactos ante scroll interno y de página sin reconstruir la lista; proteger barra masiva y primera ficha.
- La fecha confirmada permanece hasta completar el rango solicitado. Para fechas cacheadas evitar pantalla de carga; para rangos pendientes mostrar estado discreto, bloquear edición ambigua y conservar fecha previa al fallar o cambiar contexto.
- Verificar pantalla completa con axe y casos ricos, sin reducir funciones ni modificar registros existentes al navegar.
