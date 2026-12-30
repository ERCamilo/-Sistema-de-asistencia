# Especificación SDD: Auditoría UI/UX — Run 3 (`#426`, Decisión `3-C`)

Vocabulario normativo conforme a RFC 2119 (`MUST`, `SHALL`, `SHOULD`, `MAY`). Toda implementación y toda prueba DEBE referenciar explícitamente el identificador `REQ-*` correspondiente.

---

## Sub-run 3A — Tokens OKLCH, Fuentes 100 % Offline y Limpieza Tipográfica (`#426`)

### `REQ-R3A-01`: Fuentes locales offline `IBM Plex Sans` e `IBM Plex Mono`
El repositorio **MUST** incluir archivos `.woff2` locales bajo `fonts/` cubriendo como mínimo:
- `IBM Plex Sans` (pesos `400`, `500`, `600`, `700`, subset `latin`, con soporte de caracteres españoles `áéíóúñÁÉÍÓÚÑ¿¡`),
- `IBM Plex Mono` (pesos `400`, `600`, `700`, subset `latin`).
Todas las reglas `@font-face` **MUST** declarar `font-display: swap`. La atribución y licencia **SIL Open Font License 1.1** **MUST** registrarse en `THIRD_PARTY_NOTICES.md`.

- **Scenario: Arranque offline con tipografía real sin red**
  - **Given** la aplicación servida desde `dist/` completamente offline
  - **When** el navegador renderiza texto general (`H1`, cuerpo) y cifras/códigos tabulares (`001`, totales)
  - **Then** las fuentes se cargan desde `./fonts/*.woff2` locales y **MUST NOT** disparar ninguna petición a `fonts.googleapis.com` ni `fonts.gstatic.com`.

### `REQ-R3A-02`: Archivo maestro de tokens `css/tokens.css`
Se **MUST** crear `css/tokens.css` como fuente única de verdad para:
1. Tokens visuales OKLCH de `design.md` §2 (`--bg`, `--panel`, `--panel-2`, `--hover`, `--border`, `--text`, `--text-dim`, `--text-faint`, `--accent`, `--on-accent`, `--good`, `--warn`, `--bad`, `--shadow`),
2. Variables tipográficas `--font-sans: 'IBM Plex Sans', system-ui, -apple-system, sans-serif;` y `--font-mono: 'IBM Plex Mono', ui-monospace, monospace;`,
3. Declaraciones `@font-face` hacia `../fonts/*.woff2`.
Las variables duplicadas en otras hojas **SHOULD** consolidarse o heredar de `css/tokens.css` manteniendo valores cromáticos compatibles con la UI existente.

### `REQ-R3A-03`: Retiro de Google Fonts y unificación tipográfica en CSS
- `index.html` **MUST** retirar `<link href="https://fonts.googleapis.com/css2?family=Inter...">` y enlazar `css/tokens.css` como primera hoja de estilos.
- `css/sidebar-shell.css` y todas las demás hojas `css/*.css` **MUST NOT** contener referencias a `'Roboto'` ni listas divergentes de `'Inter'`; todas las declaraciones `font-family` de UI general y datos **MUST** converger hacia `var(--font-sans)` y `var(--font-mono)` preservando `font-variant-numeric: tabular-nums` en métricas.

### `REQ-R3A-04`: Integridad HTML y cero regresión CSP
`privacy.html`, `delete-account.html` e `index.html` **MUST** mantener `0` `<script>` inline, `0` atributos `on*=` y pasar íntegro `Run2CspCompliance.test.js`.

---

## Sub-run 3B — Arquitectura `@layer`, Cero `transition: all` y Reducción Segura de `!important` (`#426`)

### `REQ-R3B-01`: Orden explícito de cascada mediante `@layer`
`css/tokens.css` **MUST** declarar al inicio la jerarquía oficial de capas:
```css
@layer tokens, reset, base, layout, components, features, utilities;
```
Las reglas de `css/*.css` **MUST** ubicarse en su `@layer` correspondiente manteniendo exactamente la jerarquía visual, contraste y layout en viewports móviles (`320px`, `390px`) y de escritorio (`1280px`, `1440px`).

### `REQ-R3B-02`: Cero declaraciones `transition: all`
El `100 %` de las **`112` declaraciones `transition: all`** detectadas en `css/*.css` **MUST** reemplazarse por listas explícitas de propiedades animables (`transform`, `opacity`, `background-color`, `border-color`, `color`, `box-shadow`), dejando **`0` ocurrencias de `transition: all`** en todo `css/*.css`.

### `REQ-R3B-03`: Reducción medible y segura de `!important`
Gracias a `@layer`, se **MUST** reducir de forma medible la cantidad de `!important` innecesarios (`907` base en `css/*.css`), registrando la comparativa exacta por hoja (antes vs después) en `docs/auditoria-ui/run-03-bitacora.md`.
- **Regla de seguridad:** NO eliminar `!important` que actualmente sobreescriben atributos `style="..."` inline vivos en JS (incluyendo las 17 clases `.hover-*:hover` de Run 2) hasta que esos `style=""` sean retirados en Runs 5–10.

---

## Sub-run 3C — Bundle, Minificación y Split CSS en `scripts/build.cjs` y PWA (`#426`)

### `REQ-R3C-01`: Conservación de fuentes `css/*.css` + Split en `dist/css/` (`app-core.css` + `features/*.css`)
- Todos los `css/*.css` fuente **MUST** mantenerse en el repositorio para desarrollo local, pruebas Jest que leen `css/*.css` y fixtures HTML de scripts `check-*.cjs`.
- `scripts/build.cjs` **MUST** usar `esbuild` para concatenar y minificar CSS hacia `dist/css/` dividido en:
  1. **`dist/css/app-core.css`** (núcleo inicial indispensable al abrir la app: `tokens.css`, `styles.css`, `header.css`, `navigation.css`, `sidebar-shell.css`, `attendance_ui.css`, `app-updates.css`).
  2. **Módulos diferibles bajo `dist/css/features/*.css`** cubriendo las `17` hojas restantes (`payroll.css`, `mini-import.css`, `personnel.css`, `loans.css`, `projects-p2p.css`, `voice-notes.css`, `pettycash.css`, `settings.css`, `profile.css`, `onboarding.css`, `diagnostics.css`).
- Se **MUST** implementar `js/modules/utils/LazyCss.js` (`ensureCss(featureName)`): idempotente, cacheado por clave, seguro bajo CSP `'self'` (inserta `<link rel="stylesheet">` apuntando a rutas relativas permitidas de `css/features/...`), no-op en modo desarrollo cuando `index.html` ya carga los `<link>` fuente, y conectado en los puntos de entrada de cada módulo UI (Asistencia/Nómina/Préstamos/Caja Chica/Personal/Perfil/Mini/Onboarding/Ajustes/Voz/Diagnóstico/Proyectos-P2P) **sin añadir escrituras directas a `state`** (`npm run lint:state`).

### `REQ-R3C-02`: `dist/index.html` optimizado y reducción de peso/peticiones
- `scripts/build.cjs` **MUST** escribir `dist/index.html` reemplazando la lista de hojas individuales por el único `<link rel="stylesheet" href="css/app-core.css">` (más `<link rel="preload" as="font" type="font/woff2" crossorigin>` para los pesos principales de `IBM Plex Sans` / `IBM Plex Mono`).
- En `dist/`, las copias crudas no requeridas de los `24` CSS individuales **SHOULD NOT** publicarse redundantes ni romper rutas; las peticiones CSS de arranque **MUST** reducirse de `23` a **`1`** y el peso total del CSS minificado en `dist/css/` **MUST** reducirse significativamente respecto a `1,031.4 KB` (meta objetivo: ahorro `≥55 %`, esperando ~`250–380 KB` totales combinados).

### `REQ-R3C-03`: Coherencia total de `sw.js`, `scripts/sw-precache.cjs` y `fonts/*.woff2`
- En `sw.js`, `PRECACHE_URLS` **MUST** filtrar `.css` de la lista estática `APP_SHELL` (`!url.endsWith('.js') && !url.endsWith('.css')`, análogo a como ya excluye `.js`), delegando todo el precache de CSS y fuentes a `self.SW_PRECACHE_MANIFEST`.
- `scripts/sw-precache.cjs` **MUST** recolectar en modo desarrollo todas las hojas CSS de `index.html` y las fuentes `./fonts/*.woff2` declaradas en `css/tokens.css`, y en modo `dist/` (desde `scripts/build.cjs`) recolectar `dist/css/app-core.css`, todos los `dist/css/features/*.css` y todas las `dist/fonts/*.woff2`, verificando `100 %` existencia en `dist/`.
- Ninguna hoja inexistente ni duplicada sin uso **MUST** aparecer en `PRECACHE_URLS` para garantizar `PREPARE_APP_UPDATE` sin errores 404.

### `REQ-R3C-04`: Migración limpia de suites y scripts acoplados
Las suites `BuildScript.test.js`, `ServiceWorkerPrecacheManifest.test.js`, `NotificationActionsTests.js` y `PersonnelOfflineAssetsTests.test.js` **MUST** actualizarse en ciclo `Verde → Rojo → Verde` para validar el nuevo esquema de CSS empaquetado/dividido y `PRECACHE_URLS` manteniendo su cobertura original. `scripts/check-pwa-launch.cjs` y `scripts/check-app-updates.cjs` **MUST** servir `.woff2` con MIME `font/woff2` y mantener compatibilidad completa en actualización offline.

---

## Sub-run 3D — Guard Permanente CSS/Tipografía y Validación Integral (`#426`)

### `REQ-R3D-01`: Guard permanente `js/tests/Run3CssArchitecture.test.js`
Se **MUST** crear `js/tests/Run3CssArchitecture.test.js` verificando automáticamente:
1. `0` enlaces a `fonts.googleapis.com` o `fonts.gstatic.com` en `index.html`, `privacy.html` y `delete-account.html`.
2. Existencia real de `fonts/*.woff2` (`IBM Plex Sans` y `IBM Plex Mono`) y mención SIL OFL 1.1 en `THIRD_PARTY_NOTICES.md`.
3. `0` ocurrencias de `transition: all` y `0` referencias a `'Roboto'` en `css/*.css`.
4. Presencia de `@layer tokens, reset, base, layout, components, features, utilities;` y tokens OKLCH en `css/tokens.css`.
5. Coherencia de `dist/css/app-core.css`, `dist/css/features/*.css`, `dist/index.html` (una sola `<link rel="stylesheet">`) y reducción sustancial del peso CSS.

### `REQ-R3D-02`: Cumplimiento CSP (`2-C`), cero requests externos y cero regresiones funcionales
La verificación real en Chromium sobre `dist/` sirviendo las cabeceras de `_headers` **MUST** demostrar:
- `0` peticiones de red hacia `fonts.googleapis.com` / `fonts.gstatic.com`,
- `0` errores de consola y `0` eventos `securitypolicyviolation` (`font-src`, `style-src` si aplica a scripts, `script-src*`),
- carga efectiva de CSS diferido vía `LazyCss.js` al abrir pestañas/modales secundarios (`Nómina`, `Préstamos`, `Caja Chica`, `Ajustes`, `Personal`).

### `REQ-R3D-03`: Cierre completo de gates CI y release `v1.7.173`
- `npm test -- --silent` (suite completa, NO solo `--findRelatedTests`),
- `npm run lint:state` (`≤336`, actual `332`, `0` deuda nueva),
- `npm run sw:precache -- --check`, `npm run build` y `node scripts/release-manifest.cjs --check --release --base origin/pre-produccion --head HEAD` (`APP_VERSION` `1.7.173` conservando historial `1.7.172`, `1.7.171`, `1.7.170`, `1.7.169`),
- **16/16 checks reales de Chromium** de `.github/workflows/test.yml` en Verde.
