# Diseño técnico Run 7

## Arquitectura
Preservar import() diferido de PettyCashScreen, PettyCashCamera, PettyCashCornerEditor y LoansLedger. No mover UI pesada a coordinadores de arranque startPettyCashSync, getPettyCashBackupCoverage o LoansRuntime. No cambiar modelos financieros ni servicios de nube.

## Consolidación
Inventariar llamadas, controles y pruebas que dependen de preferencias antiguas. Primero cubrir equivalencia de flujos; luego eliminar ramas, flags y código exclusivamente legacy. Preferencias persistidas antiguas se ignoran/migran sin tocar datos financieros. No borrar helpers compartidos con la vista definitiva.

## CSS y accesibilidad
Clases semánticas locales a pettycash-screen.css, pettycash-camera.css y loan-account.css; colores OKLCH vía tokens, IBM Plex Sans/Mono, targets 44px, SVG IconSystem. Valores dinámicos solo con validación y actualización DOM acotada; no interpolar CSS arbitrario. Evitar botones anidados; si una tarjeta contiene acciones secundarias, usar un control primario independiente. Preservar foco al cerrar y cursor durante re-render; advertencias inline con estado accesible.

## Cámara
Propiedad explícita de stream y URL, invalidación de solicitudes asíncronas mediante generación de sesión, stop idempotente de pistas al ocultar o cerrar; limpiar listeners y recursos al desmontar. Separar suspensión de descarte de borradores. Calidad informativa, nunca impedir una captura válida por heurística.

## Movimiento
Aplicar continuidad localizada en paneles, sin reemplazar shell, sin desplazamientos inesperados. prefers-reduced-motion elimina interpolación; conservar foco y scroll. Seguir design.md raíz, especialmente §§2–4 y 7.

## Verificación
Script-First determinista fuera del árbol versionado, evidencia verde inicial, rojo reproducible, verde posterior. Datos sintéticos; no usar cuentas financieras reales. Comparar baseline y candidato, incluyendo pruebas de seguridad y regresiones offline/multiobra. Revisar especificación independiente cuando exista capacidad; no simular jueces flash.
