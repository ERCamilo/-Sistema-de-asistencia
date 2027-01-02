# Run 7 — Caja Chica y Préstamos definitivos

Issues #470, #434, #433; índice #439. Base `origin/pre-produccion` 7bfca5d0 (v1.7.189); destino exclusivo `pre-produccion`.

## Objetivo
Retirar interfaces financieras duplicadas únicamente después de demostrar equivalencia funcional. Consolidar Caja Chica, cámara y cuenta de préstamos sin modificar contratos de persistencia, cálculo, sincronización o aislamiento multiobra.

## Alcance
- 7A: pantalla definitiva de Caja Chica, preferencias antiguas, clases CSS, SVG, teclado y foco.
- 7B: ciclo de vida de cámara, ObjectURL, calidad de captura y tipografía.
- 7C: cuenta definitiva de préstamos, retirar vista anterior, CSS, SVG y controles semánticos.
- 7D: transiciones localizadas, movimiento reducido y verificación integral.

## Fuera de alcance
PR #422 permanece en pausa; no incorporar ramas paralelas ni modificar hooks. No alterar datos históricos ni contratos financieros. No eliminar una operación disponible solo en la vista antigua sin alternativa equivalente probada.

## Entrega
Verde → Rojo → Verde, slices de hasta 400 líneas lógicas (excepción pure-delete/move); juicio consolidado con autorización explícita; autorización separada antes de cada commit, push y apertura de PR.
