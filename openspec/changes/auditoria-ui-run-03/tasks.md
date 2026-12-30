# Tareas SDD: Auditoría UI/UX — Run 3 (`#426`, CSS `3-C` y Tipografía Offline)

> **Estado:** Implementado y verificado localmente sobre rama `feat/auditoria-ui-run-03` (base `pre-produccion` @ `8fb1df03`, `v1.7.172`).
> **Política:** `ask-always` — pedir confirmación al usuario antes del **Día del Juicio consolidado (`flash`)**, antes de `git commit`/`push` y antes de abrir PR hacia `pre-produccion`.

---

## 0. Preparación y Baseline (Verde)
- [x] 0.1 Confirmar rama `feat/auditoria-ui-run-03` alineada con `origin/pre-produccion` (`8fb1df03`, `v1.7.172`).
- [x] 0.2 Leer `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md`, `design.md`, `openspec/changes/auditoria-ui-run-03/` y `docs/auditoria-ui/run-03-bitacora.md`.
- [x] 0.3 Validar baseline: `npm run lint:state` (`332/336`) y suites críticas (`BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js`, `NotificationActionsTests.js`, `PersonnelOfflineAssetsTests.test.js`, `Run2CspCompliance.test.js`).
- [x] 0.4 Crear en `scratch/` (fuera del repo) el validador determinista **Script-First TDD** (`Rojo → Verde`) que audite: ausencia de `fonts.googleapis.com` en HTML, existencia de `fonts/*.woff2`, `0` `transition: all`, `0` `'Roboto'`, `@layer` presente, conteo exacto de `!important` antes/después, coherencia `dist/css/` vs `SW_PRECACHE_MANIFEST` y `Run2CspCompliance`.

---

## 1. Sub-run 3A — Tokens OKLCH, Fuentes 100 % Offline y Limpieza Tipográfica (`#426`)
- [x] 3A.1 (**ROJO**) Definir pruebas iniciales exigiendo `fonts/*.woff2` (`IBM Plex Sans` + `IBM Plex Mono`), `THIRD_PARTY_NOTICES.md` (SIL OFL 1.1), `css/tokens.css`, ausencia de Google Fonts en `index.html` y ausencia de `'Roboto'` / fuentes inconsistentes. Confirmar fallo inicial.
- [x] 3A.2 (**VERDE**) Descargar y verificar en `fonts/` las fuentes `.woff2` (`IBM Plex Sans` `400/500/600/700`, `IBM Plex Mono` `400/600/700`, latin) y documentar licencia en `THIRD_PARTY_NOTICES.md` (`REQ-R3A-01`).
- [x] 3A.3 (**VERDE**) Crear `css/tokens.css` con tokens OKLCH de `design.md` §2, `@font-face` (`font-display: swap`) y `--font-sans` / `--font-mono` (`REQ-R3A-02`).
- [x] 3A.4 (**VERDE**) Actualizar `index.html` retirando Google Fonts y enlazando `css/tokens.css`; migrar `Roboto` (`sidebar-shell.css`) y declaraciones tipográficas en `css/*.css` hacia `var(--font-sans)` / `var(--font-mono)` (`REQ-R3A-03`, `REQ-R3A-04`).
- [x] 3A.5 Ejecutar suites tipográficas, `Run2CspCompliance.test.js` y registrar avances en `run-03-bitacora.md`.

---

## 2. Sub-run 3B — Arquitectura `@layer`, Retiro de `transition: all` y Reducción de `!important` (`#426`)
*(Si el diff supera presupuesto revisable en un bloque, dividir ordenadamente por familias de hojas: 3B-1 base/shell/asistencia, 3B-2 features financieras/modales.)*
- [x] 3B.1 (**ROJO → VERDE**) Declarar `@layer tokens, reset, base, layout, components, features, utilities;` en `css/tokens.css` y organizar las reglas de `css/*.css` en sus capas manteniendo 100 % paridad visual (`REQ-R3B-01`).
- [x] 3B.2 (**ROJO → VERDE**) Sustituir las **`112` declaraciones `transition: all`** en `css/*.css` por propiedades explícitas (`0` restantes) (`REQ-R3B-02`).
- [x] 3B.3 (**VERDE**) Reducir `!important` innecesarios (`907` base) aprovechando `@layer`, preservando los `!important` necesarios frente a `style=""` inline (incl. las 17 clases `.hover-*:hover` de Run 2) y registrar cifra exacta por hoja en `run-03-bitacora.md` (`REQ-R3B-03`).
- [x] 3B.4 Verificar suites CSS/visuales y batería Chromium clave (`settings-layout`, `loan-history-layout`, `payroll-controls`, `mini-review-layout`).

---

## 3. Sub-run 3C — Bundle, Minificación, Split CSS (`app-core.css` + `features/*.css`) y PWA (`#426`)
- [x] 3C.1 (**VERDE**) Implementar `js/modules/utils/LazyCss.js` (idempotente, allowlisted, no-op en dev cuando no hay `app-core.css`, `≤60` líneas NASA P10, `0` escrituras a `state`) y conectarlo en los puntos de entrada de los módulos diferibles (`REQ-R3C-01`).
- [x] 3C.2 (**VERDE**) Actualizar `scripts/build.cjs` para compilar/minificar con `esbuild` `dist/css/app-core.css` y `dist/css/features/*.css`, copiar `fonts/*.woff2`, transformar `dist/index.html` (`1` stylesheet núcleo + font preload) y mantener `css/*.css` fuente intactos en el repo (`REQ-R3C-01`, `REQ-R3C-02`).
- [x] 3C.3 (**VERDE**) Actualizar `sw.js` (excluir `.css` de `APP_SHELL` estático en `PRECACHE_URLS`), `scripts/sw-precache.cjs` (recolectar CSS y `.woff2` para dev y `dist/`) y MIME `font/woff2` en `check-pwa-launch.cjs` / `check-app-updates.cjs` (`REQ-R3C-03`).
- [x] 3C.4 (**Verde → Rojo → Verde**) Migrar las **4 suites acopladas** (`BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js`, `NotificationActionsTests.js`, `PersonnelOfflineAssetsTests.test.js`) y añadir pruebas unitarias para `LazyCss.js` (`REQ-R3C-04`).
- [x] 3C.5 Correr `npm run sw:precache && npm run build` y verificar `test:pwa-launch` + `test:app-updates` en Chromium real.

---

## 4. Sub-run 3D — Guard Permanente `Run3CssArchitecture`, CSP/Offline Real y Cierre (`#426`)
- [x] 3D.1 (**ROJO → VERDE**) Implementar `js/tests/Run3CssArchitecture.test.js` verificando offline fonts, `tokens.css`, `@layer`, `0` `transition: all`, `0` `'Roboto'`, `dist/index.html` con 1 hoja núcleo y reducción de peso CSS (`REQ-R3D-01`).
- [x] 3D.2 (**VERDE**) Subir `APP_VERSION` a `1.7.173` (o superior a `origin/pre-produccion`) + `CHANGELOG[0]` en `AppVersion.js` conservando entradas históricas intactas, y correr `npm run sw:precache && npm run build`.
- [x] 3D.3 (**VERDE**) Verificar en Chromium real sobre `dist/` aplicando cabeceras `_headers`: `0` requests externos a `fonts.googleapis.com` / `fonts.gstatic.com`, `0` violaciones CSP en scripts/fuentes, carga dinámica de `css/features/*.css` al navegar, y los **16/16 checks Chromium CI** de `.github/workflows/test.yml` (`REQ-R3D-02`, `REQ-R3D-03`).

---

## 5. Cierre, Día del Juicio y Entrega
- [x] 5.1 Ejecutar verificador Script-First en `scratch/` (`ok: true`) + suite Jest completa **`npm test -- --silent`** + **`npm run lint:state`** (`332/336`, sin deuda nueva) + **`npm run sw:precache -- --check`** + **`node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD`**.
- [x] 5.2 **Pedir confirmación al usuario (`ask-always`)** antes de lanzar el **Día del Juicio consolidado** (2 jueces **GPT Luna** en paralelo con autorización del usuario **limpios sin skills extra ni Caveman**, máx. 2 rondas).
- [x] 5.3 Completar `docs/auditoria-ui/run-03-bitacora.md` (tabla comparativa antes/después) y actualizar `docs/auditoria-ui/LIBRO-DE-DESARROLLO.md` tras `JUDGMENT: APPROVED`, pedir confirmación para commit/push (ejecutando post-commit `git checkout -- sw.js js/modules/config/BuildInfo.js && npm run build`) y abrir PR hacia `pre-produccion` para revisión del Coordinador-Verificador.

- El commit `bd6f354b` pasó el control de release contra `HEAD` y se publicó en el [PR #453](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/453) para revisión.

- Seguimiento del Día del Juicio. Se corrigió la carga del CSS de Reconciliación al abrirla directamente y se cubrieron las entradas directas de Voz. La comprobación del modal pasó de rojo a verde offline. Los dos jueces aprobaron el candidato pre-commit en segunda ronda. La repetición final aprobó 16/16 comprobaciones Chromium y 8,047 pruebas Jest. La meta orientativa de ahorro del 55% de CSS total sigue pendiente.

- [ ] 5.4 Publicar las correcciones de revisión tras recibir las autorizaciones de commit y push, ejecutar el control de release contra el nuevo `HEAD` y entregar el resultado al Coordinador-Verificador.
