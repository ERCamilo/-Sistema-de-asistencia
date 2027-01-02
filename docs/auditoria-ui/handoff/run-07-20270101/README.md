# Run 7 — Handoff Codex: checkpoint histórico (NO RELEASE)

Issue coordinador: #608. Plan general: #470; Caja Chica #434; Préstamos #433. PR candidato existente: #550. Esta rama documental preserva los cambios históricos sin ejecutar código desactualizado ni elevar versión.

## Recuperación exacta del checkpoint

- Base histórica: 7bfca5d007fad2d0d3ea4a7ff776e3012aab5f9f.
- Árbol Git esperado tras aplicar el parche al índice: 19e1ec61eb29529c3326456230e374097ac363f3.
- 59 archivos históricos: 48 modificados + 11 nuevos.
- Parche íntegro: historical-worktree.patch.gz. Verificado aplicando a índice temporal y comparando árbol Git y SHA256 de las 59 rutas.
- La corrección posterior de comprobantes y sus pruebas se preservan por separado en pcPhotoEdit-fix.patch.gz y Run7ReviewPhotoRace.test.js.txt; corresponden al SHA 3967b24b de #550. No aplicar automáticamente sobre el checkpoint ni sobre la base de preproducción vigente.

Recuperar solo como referencia (desde un clon del repo):

    git worktree add --detach ../sa-run07-historical 7bfca5d007fad2d0d3ea4a7ff776e3012aab5f9f
    cd ../sa-run07-historical
    gzip -dc /ruta/al/archivo/historical-worktree.patch.gz.gz | git apply --index -
    git write-tree
    sha256sum -c /ruta/al/archivo/historical-files.sha256

El árbol resultante debe coincidir con el indicado arriba. Verifique los hashes antes de utilizar material histórico; no haga merge de ese árbol. Use una rama nueva sobre origin/pre-produccion actualizado para los PR reales de implementación.

## Documentos

- historical-plan.md, historical-bitacora.md, historical-tasks.md: mapa e historial de trabajo del corte original.
- handoff-context.md: instrucciones detalladas, fases P0–P5, evidencias y riesgos del corte 01/01/2027.
- artifacts.sha256 y publication.sha256: comprobación de integridad. Las pruebas antiguas no equivalen a validación del HEAD de hoy.

## Restricción

En este PR documental, no cambiar archivos de ejecución, versiones, hooks ni desplegar; tampoco fusionar como versión de lanzamiento. La solución de fotos debe evaluarse contra la base vigente; los PR #551 y #554 ya se fusionaron con SHA diferentes a los ensayados. Conservar #513 (y su integración preproducción #586) y coordinar #579. El progreso 57.3% es histórico, no ratificado sobre la base actual.

Los archivos .patch.gz son los parches originales comprimidos sin pérdida. Comparar el resultado de gzip -dc sobre cada uno con original-patches.sha256 antes de aplicarlos.
