# Diseño Técnico: Run 3 — Arquitectura CSS `3-C`, Fuentes Offline y Bundle/Split en `dist/`

## 1. Estrategia Dual: Código Fuente vs. `dist/` (Sin Romper Tests Ni Scripts Dev)

Al igual que `js/app.js` mantiene ~532 módulos sueltos en desarrollo mientras `scripts/build.cjs` empaqueta `dist/js/app.js`, los **23 archivos `css/*.css` fuente (más `css/tokens.css`) se conservan en el repo**:
- **`20+` tests Jest** (p. ej. `PayrollHistoryUI.test.js`, `EmployeeDirectoryTests.test.js`, `MiniAttendanceWiringTests.test.js`, `AttendanceSyncRingTests.js`, `FinancialDesktopLayoutTests.js`, `PettyCashButtonStyles.test.js`) y varios scripts `check-*.cjs` leen directamente archivos bajo `css/`.
- **En desarrollo local** (`index.html` en raíz): se enlazan `css/tokens.css` y las hojas locales (sin Google Fonts).
- **En producción (`dist/` generado por `scripts/build.cjs`)**:
  - `esbuild` bundlea y minifica las hojas núcleo en `dist/css/app-core.css`.
  - `esbuild` bundlea y minifica cada grupo diferible en `dist/css/features/<grupo>.css`.
  - `scripts/build.cjs` reescribe `dist/index.html` reemplazando los `<link rel="stylesheet" href="css/...">` por:
    1. `<link rel="preload" as="font" type="font/woff2" href="fonts/ibm-plex-sans-400.woff2" crossorigin>` (y pesos clave),
    2. `<link rel="stylesheet" href="css/app-core.css">`.
  - Los `css/*.css` individuales crudos NO se dejan duplicados innecesariamente como hojas sueltas no referenciadas en `dist/` (o si se excluyen de `dist/css/` tras generar `app-core.css` y `features/*.css`, verificar que `check-app-updates.cjs` / `sw-precache` solo usen rutas reales). *Nota sobre `check-app-updates.cjs`: este script levanta un servidor sobre la raíz del repo (`ROOT`), no sobre `dist/`, usando `css/styles.css` para pruebas unitarias de cache; verificar que `check-pwa-launch.cjs` (que sí sirve `DIST`) funcione al 100 % con `dist/css/app-core.css` y `dist/css/features/*.css`.*

---

## 2. Clasificación Completa: Núcleo vs. Módulos Diferibles (`23 + 1` Hojas)

### 2.1 Núcleo inicial (`dist/css/app-core.css`, 7 hojas — ~341.7 KB crudos antes de minificar)
| Archivo fuente | Peso crudo | Justificación de carga inicial |
| :--- | :---: | :--- |
| `css/tokens.css` *(nuevo)* | ~4 KB | `@layer` order, `@font-face`, tokens OKLCH y tipografía `--font-sans` / `--font-mono`. |
| `css/styles.css` | `170.2 KB` | Base global, variables heredadas, modales, botones, toasts, clases `.hover-*`, tarjetas base. |
| `css/header.css` | `17.0 KB` | Cabecera superior fija, píldora de usuario, indicadores de red/sincronización. |
| `css/navigation.css` | `14.6 KB` | Barra inferior móvil (`BottomNav`) y controles globales de navegación. |
| `css/sidebar-shell.css` | `40.8 KB` | Contenedor del shell en escritorio (`Desktop` / `Sidebar`). |
| `css/attendance_ui.css` | `95.2 KB` | Pantalla principal por defecto al abrir la app (lista diaria/semanal y detalle). |
| `css/app-updates.css` | `3.9 KB` | Diálogo de novedades y actualizaciones PWA visible desde el arranque. |

### 2.2 Hojas diferibles bajo demanda (`dist/css/features/*.css`, 17 hojas — `689.7 KB` crudos)
| Bundle en `dist/css/features/` | Hojas fuente agrupadas | Peso crudo | Puntos de activación (`LazyCss.ensureCss(...)`) |
| :--- | :--- | :---: | :--- |
| `payroll.css` | `css/payroll-redesign.css` | `195.2 KB` | Tab/vista Nómina, historial de cierres y revisión SplitX |
| `mini-import.css` | `css/mini-attendance-onboarding.css` | `111.8 KB` | Modal importación Mini (`MiniAttendanceImportModal`) |
| `personnel.css` | `css/personnel.css` | `61.3 KB` | Tab/gestión de Personal, Puestos y Líderes |
| `loans.css` | `css/loan-account.css` | `54.0 KB` | Módulo y vistas de Préstamos (`LoansLedger`, `LoanAccountView`) |
| `projects-p2p.css` | `css/project-management.css`, `css/maintenance.css`, `css/p2p-transfer.css` | `92.7 KB` | Gestión multiobra, reconciliación, duplicados y transferencia P2P |
| `voice-notes.css` | `css/voice-mvp.css`, `css/voice-settings.css`, `css/notes-center.css` | `59.6 KB` | Voz MVP, configuración de voz y Centro de Notas |
| `pettycash.css` | `css/pettycash-screen.css`, `css/pettycash-camera.css` | `55.6 KB` | Caja Chica y cámara/visor de comprobantes |
| `settings.css` | `css/settings.css`, `css/nfc-test.css` | `27.6 KB` | Ajustes y lector NFC |
| `diagnostics.css` | `css/firebase-diagnostics-lab.css` | `18.5 KB` | Laboratorio de Diagnóstico Firebase / Sync |
| `profile.css` | `css/employee_profile.css` | `8.8 KB` | Perfil de Empleado (`EmployeeProfileModal`) |
| `onboarding.css` | `css/onboarding-v2.css` | `4.5 KB` | Asistente de bienvenida / Onboarding v2 |

---

## 3. Diseño de `js/modules/utils/LazyCss.js` (Poka-Yoke + CSP + Sin `lint:state`)

1. **Mapa cerrado (allowlist):** solo permite claves conocidas (`payroll`, `mini-import`, `personnel`, `loans`, `projects-p2p`, `voice-notes`, `pettycash`, `settings`, `diagnostics`, `profile`, `onboarding`) mapeadas a `./css/features/<clave>.css`. Ignora o rechaza claves desconocidas (`TypeError` o retorno resuelto seguro).
2. **Detección modo desarrollo vs `dist/`:**
   - En modo desarrollo (`document.querySelector('link[rel="stylesheet"][href*="css/app-core.css"]') === null`), `index.html` ya incluyó las hojas individuales en `<head>` → `ensureCss(key)` resuelve inmediatamente sin insertar `<link>` redundante que daría 404.
   - En modo producción (`app-core.css` presente), busca `<link data-lazy-css="${key}">`: si ya existe, reutiliza su promesa en un `Map` interno; si no, crea `<link rel="stylesheet" href="./css/features/${key}.css" data-lazy-css="${key}">` en `document.head` y resuelve en `onload`/`onerror` (nunca lanza ni bloquea el hilo JS si falla offline; los archivos además estarán en `SW_PRECACHE_MANIFEST`).
3. **Cero riesgo CSP y NASA P10:** funciones `≤40` líneas, sin atributos `on*=`, sin `innerHTML`, sin escrituras a `state`.

---

## 4. Fuentes Offline (`fonts/`) y CSP `font-src`

- **Ubicación:** `fonts/ibm-plex-sans-{400,500,600,700}.woff2` e `fonts/ibm-plex-mono-{400,600,700}.woff2` (subsets `latin` oficiales de `@ibm/plex` o Fontsource bajo **SIL OFL 1.1**, descargadas a `fonts/` durante 3A sin dejar dependencia en `package.json`).
- **`THIRD_PARTY_NOTICES.md`:** añadir sección `IBM Plex Sans & IBM Plex Mono` con licencia SIL OFL 1.1 y copyright IBM.
- **CSP `_headers`:** `font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com;` ya permite `'self'` para `./fonts/*.woff2`. Al quitar Google Fonts de `index.html`, se puede conservar temporalmente o verificar `HeadersFileTests.js` para no romper reglas existentes si algún CDN secundario lo requiere (`font-awesome`/otros); el requisito clave es `0` requests de red hacia Google Fonts al abrir la app.

---

## 5. Cascada `@layer` y Limpieza de `transition: all` / `!important` (Sub-run 3B)

Orden de capas en `css/tokens.css`:
```css
@layer tokens, reset, base, layout, components, features, utilities;
```
- **Regla práctica de `esbuild` con `@import` y `@layer`:** declarar `@layer tokens, reset, base, layout, components, features, utilities;` al principio de `css/tokens.css` (y en el entrypoint CSS de `app-core.css` / `features/*.css`), envolviendo los bloques de cada hoja en `@layer base { ... }`, `@layer layout { ... }`, `@layer components { ... }`, `@layer features { ... }` o `@layer utilities { ... }` (las `@keyframes` y `:root` quedan válidas dentro o en `@layer tokens`).
- **`112` `transition: all` → propiedades explícitas:** auditar cada bloque para usar únicamente las propiedades que realmente cambian en hover/active/focus (ej. `transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, transform 0.2s ease, opacity 0.2s ease;`).
- **`907` `!important`:** reducir los que solo existían para ganar especificidad entre hojas CSS ahora ordenadas por `@layer`, verificando visualmente los breakpoints móviles y manteniendo cualquier `!important` que compita con atributos `style="..."` inline en HTML/JS (como las 17 clases `.hover-*:hover` de `css/styles.css`).

---

## 6. Actualización Coordinada de `sw.js`, `sw-precache.cjs` y Suites Acopladas

- **`sw.js`:**
  ```js
  ...APP_SHELL.filter((url) => !url.endsWith('.js') && !url.endsWith('.css')),
  ```
  Esto evita que `sw.js` en `dist/` intente precachear hojas crudas (`./css/payroll-redesign.css`, etc.) que ya fueron reemplazadas por `app-core.css` + `features/*.css`.
- **`scripts/sw-precache.cjs`:**
  - Añadir extracción de `url("../fonts/*.woff2")` desde `tokens.css` / CSS enlazados (o recolección determinista de `./fonts/*.woff2` referenciados en CSS).
  - Permitir pasar una lista extra o escanear `dist/css/features/*.css` desde `scripts/build.cjs` para generar `dist/sw-precache-manifest.js` incluyendo `./css/app-core.css`, todas las `./css/features/*.css` y `./fonts/*.woff2`.
- **4 suites Jest + 2 scripts Chromium a migrar en `3C`:**
  1. [`js/tests/BuildScript.test.js`](../../js/tests/BuildScript.test.js): asertar `dist/index.html` transformado (1 CSS `app-core.css`, `0` Google Fonts), existencia de `dist/css/app-core.css`, `dist/css/features/*.css`, `dist/fonts/*.woff2`, ausencia de `css/*.css` redundantes si se excluyen, y `100 %` coherencia de `APP_SHELL` + `sw-precache-manifest.js` contra `dist/`.
  2. [`js/tests/ServiceWorkerPrecacheManifest.test.js`](../../js/tests/ServiceWorkerPrecacheManifest.test.js): incluir `./fonts/*.woff2` esperadas, reflejar que `PRECACHE_URLS` toma los CSS desde el manifiesto en lugar de `APP_SHELL` fijo, y mantener la prueba de precache offline.
  3. [`js/tests/NotificationActionsTests.js`](../../js/tests/NotificationActionsTests.js#L311-L324): actualizar el test del shell offline para validar que la lista en `sw.js` o el flujo de precache/build cubre `icon.svg`, los CSS núcleo y las fuentes locales sin exigir los 4 CSS crudos en `APP_SHELL`.
  4. [`js/tests/PersonnelOfflineAssetsTests.test.js`](../../js/tests/PersonnelOfflineAssetsTests.test.js#L6-L14): validar que `css/personnel.css` está cargado en dev (`index.html`), mapeado como módulo diferible `css/features/personnel.css` en `dist/`/`LazyCss.js` y cubierto en `SW_PRECACHE_MANIFEST`.
  5. [`scripts/check-pwa-launch.cjs`](../../scripts/check-pwa-launch.cjs) y [`scripts/check-app-updates.cjs`](../../scripts/check-app-updates.cjs): añadir soporte MIME `'.woff2': 'font/woff2'` en sus servidores HTTP locales.

---

## 7. Release, Hooks y Pausa de PRs Paralelos

- **PR `#447` (`css/settings.css`) y PR `#422` (`css/sidebar-shell.css`)**: permanecen en pausa hasta terminar Run 3.
- **Versionado**: subir `APP_VERSION` de `1.7.172` a **`1.7.173`** (o superior a `origin/pre-produccion`) con su entrada `CHANGELOG[0]` en `AppVersion.js`, conservando intactas todas las entradas históricas (`1.7.172`, `1.7.171`, `1.7.170`, `1.7.169`...).
- **Regla de hooks post-commit**: tras cada `git commit`, ejecutar `git checkout -- sw.js js/modules/config/BuildInfo.js && npm run build`.
