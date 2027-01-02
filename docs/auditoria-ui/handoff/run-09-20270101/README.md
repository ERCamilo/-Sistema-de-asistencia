# Run 9 — checkpoint histórico para Codex (#607)

Respaldo documental, no implementación ejecutable ni release. El commit que lo contiene está basado en pre-produccion y no modifica runtime ni versiones. No fusionar esta rama como solución del Run 9. #607 es el encargo operativo, #472 el coordinador, #437 el padre y #439 el índice.

## Recuperación exacta
1. Leer refs.txt (base histórica, árbol reconstruido y base de la rama documental). Verificar SHA256SUMS.
2. Conservar una copia de changes.patch fuera de la rama documental antes de cambiar de rama. Crear un worktree temporal y aislado desde la base histórica indicada en refs.txt. Ejecutar git apply --check --whitespace=nowarn /ruta/changes.patch y git apply --index --whitespace=nowarn /ruta/changes.patch desde ese worktree. Verificar git write-tree contra el árbol indicado. Se conserva incluso una línea vacía final histórica en ProjectReconciliationDependencies.js; corregir en el candidato, no en el respaldo. El parche contiene todos los archivos originales modificados y nuevos, SDD, tests, plan y bitácora; el manifiesto es histórico.
3. Crear/continuar feat/auditoria-ui-run-09 desde origin/pre-produccion actualizado. No aplicar ciegamente el controlador antiguo: comparar el trabajo reconstruido y la base nueva, trasladar por intención, conservar nuevas funciones. No copiar manifiesto histórico: regenerarlo.
4. Seguir #607, #472 y los documentos recuperados. Ejecutar pruebas de base y candidato actual, mejorar reflow si persiste, validar release, y pedir autorización explícita antes de cada commit, push, PR, juicio y merge de integración.
5. Este snapshot no tiene autorización de release, despliegue ni merge. No toca .githooks ni sustituye la validación de una futura entrega.

## Evidencia histórica
Resultados del 15 de diciembre de 2026 sobre f493db60, NO sobre preproducción actual. browser-fixture.cjs.txt es texto de la fixture de pruebas aislada (datos sintéticos, Firebase simulado), no un script de producción. Adaptar rutas y Chromium al entorno, comparar CSS base/candidato por separado. La medición de fuente raíz al 200% es parcial, no certificación WCAG. jest-summary.json resume la ejecución histórica; el JSON bruto se conserva en A2. Los documentos históricos no son estado actualizado.
