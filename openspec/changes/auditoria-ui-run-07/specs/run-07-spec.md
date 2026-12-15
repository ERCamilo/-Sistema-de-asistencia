# Especificación normativa Run 7

MUST/SHALL indican requisitos obligatorios; SHOULD indica recomendación.

| REQ | Contrato obligatorio | Evidencia requerida |
|---|---|---|
| REQ-R7A-01 | PettyCashScreen MUST ser la única pantalla; preferencias previas no pueden reactivar legacy. Retirar _projectBody y toggle solo tras equivalencia. | Inventario de acciones, pruebas de preferencias y navegación; PettyCashScreen/ScreenWiring. |
| REQ-R7A-02 | Conservar búsqueda, filtros, edición, comprobantes, OCR, exportación, revisión, permisos y alcance obra/cuenta. | Jest focalizado, test:pettycash-search, pruebas de persistencia y aislamiento. |
| REQ-R7A-03 | Sustituir estilos inline y emojis de presentación por clases con tokens y SVG; tarjetas activables una vez por Enter/Espacio; foco lógico al abrir/cerrar aside. | Inventario estático y pruebas DOM/Chromium teclado. |
| REQ-R7B-01 | Ocultar/suspender/cerrar MUST detener todas las pistas, incluso si getUserMedia resuelve tarde; no reiniciar sin acción segura. | Pruebas de carreras, visibilitychange, pagehide, reapertura. |
| REQ-R7B-02 | Cada ObjectURL MUST tener propietario y revocación en cierre, reemplazo y error; preservar capturas válidas. | Balance create/revoke y pruebas de lotes/errores. |
| REQ-R7B-03 | Aviso de baja luz/nitidez MUST ser no bloqueante, accesible, sin éxito falso; tipografía IBM Plex Sans offline. | PettyCashShotQuality, Chromium y contraste. |
| REQ-R7C-01 | LoanAccountView MUST ser única vista; preferencia classic no puede reactivarla; retirar EmployeeLoansDetail tras equivalencia. | Matriz de operaciones y pruebas de preferencias, contratos y voz. |
| REQ-R7C-02 | Conservar importes, movimientos, abonos, anulaciones, acuerdos, consolidación, exportación, historial, alcance y solo lectura. | Jest financiero, test:loan-history-layout, test:loans-load-time. |
| REQ-R7C-03 | Migrar estilos/emojis de presentación y seis controles clickeables a botones semánticos, con nombre y foco visible. | Inventario y pruebas de teclado. |
| REQ-R7D-01 | Paneles internos MUST preservar scroll/foco, no reanimar pantalla completa; reduced-motion aplica estado final inmediato. | Chromium en historial, duplicados, consolidación y exportación. |
| REQ-R7D-02 | MUST conservar code splitting, SafeHtml, CSP, cero transition:all, cero deuda nueva y funciones modificadas/nuevas <=60 líneas. | Run4CodeSplitting.test.js, guard estático, lint:state, build. |
| REQ-R7D-03 | MUST pasar suite completa, precache, build, Chromium workflow, axe WCAG 2.1/2.2 AA (320/390/1440, 100/200%); conservar historial de versión y stamps AST4. | Logs, release-manifest contra origin/pre-produccion y HEAD; trazabilidad por REQ. |

Los nombres concretos de nuevas pruebas y rutas de implementación se completarán en la bitácora por slice. Ninguna fila representa un resultado aprobado todavía.
