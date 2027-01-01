# Aceptación protegida — fase 1

El workflow ejecuta pruebas independientes de las que modifica el desarrollador.
El pack de confianza está fijado por SHA completo a c7e11174f8231664c250a13f9113faa1e6e506ce; el manifiesto de ese commit contiene SHA-256 de los tests, configuración Jest/Babel, mocks, fixture Chromium, lockfiles y guard. El candidato se ejecuta en un checkout descartable separado. No se instalan sus dependencias ni se ejecutan sus lifecycle scripts. Las reglas Firestore son las del candidato, no las del pack. No se usan credenciales de producción. Los tests normales continúan en el job Jest suite.

Cobertura inicial: 8 pruebas de reconciliación, 8 de cola de asistencia, 7 del origen de configuración de nómina con Firestore real y fixture Mini Chromium. Se verifica el número exacto y ausencia de skip en Jest/emulador. Agregar casos de Run05 cuando el código corregido esté integrado; no congelar un candidato conocido en rojo en preproducción.

## Activación administrativa (pendiente de propietario independiente)

1. Tras aprobar y fusionar esta infraestructura, exigir en main y pre-produccion los tres checks Protected acceptance (jest), Protected acceptance (chromium), Protected acceptance (firestore); conservar Jest suite y Cloudflare Pages existentes. Probar en un PR controlado, antes de activar.
2. Proteger archivos .github/workflows/**, qa/protected-acceptance/**, CODEOWNERS, políticas y configuraciones; exigir revisión de un propietario humano o una identidad de auditoría distinta del agente, con dismiss stale approvals, sin bypass del agente. No usar ERCamilo como identidad independiente si el agente también tiene acceso administrativo a ERCamilo.
3. El hash y el pin detectan cambios del pack, pero un agente con capacidad de modificar el workflow o los permisos puede reemplazar ambos, fabricar un reporte o simular un check. Un hash NO sustituye permisos ni firmas. Para amenaza deliberada, trasladar pack y workflow a repo de auditoría administrado por otro principal, con checks reportados por GitHub App independiente (sin credenciales en ejecución del candidato), reglas requeridas vinculadas a esa App y firma verificable del manifiesto por una clave fuera del agente. Separar runner de candidato y verificador; aislar red/FS con sandbox, ejecutar en runner efímero sin secretos. No usar pull_request_target para ejecutar código del PR.
4. Rotación: auditor modifica pack, ejecuta positivos y negativos, verifica SHA y resultados; crea commit inmutable, revisa pin en PR independiente, y registra aprobación. El desarrollador no modifica el ancla. La fase 1 es una barrera contra cambios de tests/configuración del candidato, no una prueba antifraude completa.
5. La puerta de rendimiento de 60 FPS permanece fuera de esta intervención; no rebajar métricas ni umbrales. No activar reglas que bloqueen ramas antes de que los checks estén disponibles.

## Comandos

Desde un checkout confiable: python3 qa/protected-acceptance/guard.py verify. El workflow usa prepare para copiar la configuración y las pruebas a un checkout separado, y result para comprobar el reporte exacto. Una modificación de los tests del candidato no sustituye la copia del pack; una modificación de un archivo del pack rompe verify. Los resultados son sintéticos y no acceden a datos reales.
