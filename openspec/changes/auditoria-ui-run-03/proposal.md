# Propuesta SDD: Auditoría UI/UX — Run 3 (`#426`, Fuentes Offline, `@layer` y Bundle/Split CSS `3-C`)

**Estado:** Delegado por Coordinador — Listo para ejecución
**Rama:** `feat/auditoria-ui-run-03` (desde `pre-produccion` @ `8fb1df03`, destino PR: `pre-produccion`)
**Issues vinculados:** `#426` (Diseño/CSS y Tipografía), índice `#439`
**Sub-issues delegados:** `3A`, `3B`, `3C`, `3D` enlazados en `#426`
**Política de entrega:** `ask-always` (ningún `git commit`, `git push`, Día del Juicio ni PR sin aprobación explícita del usuario)
**Versión base actual:** `v1.7.172` (`AppVersion.js` en `pre-produccion`; próxima versión al implementar Run 3: `v1.7.173`, o superior si `origin/pre-produccion` avanza antes)

---

## 1. Resumen Ejecutivo (Baseline Verificado en `8fb1df03`)

El Run 3 resuelve la deuda P1 de arquitectura CSS, carga tipográfica offline y payload inicial (`#426`):

1. **Inconsistencia tipográfica y dependencia externa**: `index.html` descarga únicamente **Inter** desde Google Fonts (`fonts.googleapis.com`), **`0` fuentes `.woff2` locales**, mientras `design.md` §3 exige `'IBM Plex Sans'` + `'IBM Plex Mono'`. En las hojas CSS actuales coexisten `Inter` (`22` hojas), `IBM Plex Mono` (`11`), `IBM Plex Sans` (`5`) y `Roboto` (`1` en `css/sidebar-shell.css`).
2. **Payload CSS sin empaquetar ni dividir**: se sirven **`23` hojas CSS separadas (`1,056,186 bytes` = `1,031.4 KB`)** en `index.html` (`24` peticiones contando Google Fonts) porque `scripts/build.cjs` solo empaqueta `js/app.js`.
3. **Deuda de cascada y animaciones**: existen **`112` declaraciones `transition: all`** (`styles.css`: `53`, `payroll-redesign.css`: `22`, `attendance_ui.css`: `11`, `mini-attendance-onboarding.css`: `9`, `employee_profile.css`: `6`, `header.css`: `4`, `settings.css`: `3`, `maintenance.css`: `2`, `navigation.css`: `2`) y **`907` usos de `!important`** (`attendance_ui.css`: `273`, `mini-attendance-onboarding.css`: `218`, `styles.css`: `108`, `payroll-redesign.css`: `57`, etc.).

---

## 2. Decisiones Bloqueadas Aplicables

| Decisión | Selección | Impacto en Run 3 |
| :---: | :--- | :--- |
| **3-C** | **Fuentes 100 % offline + `@layer` + CSS partido (núcleo + módulos bajo demanda)** | Empaqueta `.woff2` locales de `IBM Plex Sans` + `IBM Plex Mono` con licencia OFL; ordena la cascada en `@layer`; consolida tokens OKLCH en `css/tokens.css`; y compila en `dist/` un núcleo `dist/css/app-core.css` + hojas diferibles `dist/css/features/*.css` conservando `css/*.css` en el repo para desarrollo y pruebas Jest. |
| **2-C** | Doble cabecera CSP (`Enforcing` scripts + `Report-Only` estilos) | Prohibido introducir `<style>`/`<script>` inline o `on*=`. Las fuentes y CSS locales cumplen `'self'` y permiten retirar `fonts.googleapis.com` de uso en producción. |
| **7-C** | Regla híbrida Google (`≤400` líneas lógicas por slice) | Run 3 se ejecuta en **4 sub-runs (`3A`, `3B`, `3C`, `3D`)**. En `3B` (limpieza de `112` `transition: all` y `!important` en CSS), dividir por grupos de hojas si el diff neto supera las 400 líneas para mantener revisión atómica. |
| **Protocolo Operativo** | Script-First + subagentes limpios | Verificación determinista en `scratch/`; Día del Juicio consolidado en modelo **`flash`** sin skills extra ni bloque Caveman, pidiendo confirmación previa al usuario (`ask-always`). |

---

## 3. Alcance por Sub-Runs

| Sub-run | Alcance | Entregables principales | Requisitos |
| :---: | :--- | :--- | :--- |
| **3A** | Tokens OKLCH (`css/tokens.css`), fuentes 100 % offline (`IBM Plex Sans` + `IBM Plex Mono`) y limpieza tipográfica | `fonts/*.woff2`, `THIRD_PARTY_NOTICES.md`, `css/tokens.css`, `index.html`, unificación `Inter`/`Roboto` → `var(--font-sans)`/`var(--font-mono)` | `REQ-R3A-01` .. `REQ-R3A-04` |
| **3B** | Arquitectura `@layer`, retiro del 100 % de `112` `transition: all` y reducción segura de `!important` | `@layer` en `css/tokens.css` y hojas `css/*.css`, `0` `transition: all`, reducción documentada de `!important` sin romper overrides a `style=""` inline | `REQ-R3B-01` .. `REQ-R3B-03` |
| **3C** | Empaquetado, minificación y split CSS (núcleo + módulos bajo demanda) en `scripts/build.cjs`, `LazyCss.js` y PWA | `dist/css/app-core.css`, `dist/css/features/*.css`, `dist/index.html`, `js/modules/utils/LazyCss.js`, `scripts/sw-precache.cjs`, `sw.js`, migración de 4 suites acopladas + 2 scripts Chromium | `REQ-R3C-01` .. `REQ-R3C-04` |
| **3D** | Suite guard `Run3CssArchitecture.test.js`, verificación Chromium (`16/16` + `0` peticiones a Google Fonts + CSP), `v1.7.173` y cierre | `js/tests/Run3CssArchitecture.test.js`, validación `dist/` + `_headers`, bitácora y Libro | `REQ-R3D-01` .. `REQ-R3D-03` |

---

## 4. Fuera de Alcance y PRs en Pausa Coordinada

- **No activar code-splitting de JavaScript** (`import()` diferido de módulos JS en `scripts/build.cjs`): pertenece a **Run 4 (`#427`)**.
- **No rediseñar componentes ni retirar `style=""` inline masivo** dentro de plantillas JS (pertenece a Runs 5–10). Conservar intactos los `!important` de `.hover-*:hover` añadidos en Run 2 mientras esos elementos mantengan `style=""` inline.
- **No añadir dependencias npm externas** (`esbuild` ya está instalado en `package.json`).
- **PRs paralelos en pausa coordinada hasta cerrar Run 3:** `#447` (`feat/android-settings-menu-20261207`, `css/settings.css`) y `#422` (`feat/desktop-menu-only-20261207`, `css/sidebar-shell.css`) permanecen en pausa hasta integrar Run 3; no asumir ni portar sus cambios aquí.

---

## 5. Plan de Rollback

- Run 3 no modifica esquemas de IndexedDB, `localStorage`, Firestore ni formato de datos.
- Al preservar todos los archivos fuente `css/*.css` en la raíz, cualquier ajuste de `@layer` o empaquetado CSS es reversible de manera atómica por archivo o revertiendo el build en `scripts/build.cjs`.
- El Service Worker precachea `dist/css/app-core.css` y `dist/css/features/*.css` desde `SW_PRECACHE_MANIFEST` y valida cada recurso en `dist/` mediante `BuildScript.test.js` antes de poder fusionar.
