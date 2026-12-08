# Run 3 — Bitácora: Fuentes Offline, `@layer` y Bundle/Split CSS `3-C` (`#426`)

> **Estado actual:** 🚧 **Delegado y listo para ejecución** sobre rama `feat/auditoria-ui-run-03` (base `pre-produccion` @ `8fb1df03`, `v1.7.172`). Decisión **#3 = `3-C`** bloqueada por el usuario.

| Campo | Valor |
|---|---|
| Unidad | Run 3 — Sub-runs `3A`, `3B`, `3C`, `3D` |
| Rama | `feat/auditoria-ui-run-03` (base y destino PR: `pre-produccion`) |
| Spec SDD | `openspec/changes/auditoria-ui-run-03/` |
| Issue principal | `#426` (índice `#439`) |
| Sub-issues delegados | *Por enlazar tras creación en coordinación* |
| Baseline verificado (`8fb1df03`) | `23` hojas CSS (`1,056,186 B` = `1,031.4 KB`), `24` `<link rel="stylesheet">` en `index.html` (incl. Google Fonts Inter), `0` `.woff2` locales, `112` `transition: all`, `907` `!important`, `Inter` (`22`), `IBM Plex Mono` (`11`), `IBM Plex Sans` (`5`), `Roboto` (`1`), `15` CSS en `sw.js APP_SHELL`, `lint:state` `332/336`, versión base `1.7.172` |

---

## Métricas Base por Hoja CSS (`pre-produccion` @ `8fb1df03`)

| Hoja CSS | Grupo destino en `dist/` | KB crudos | `transition: all` | `!important` | Fuentes detectadas |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `css/styles.css` | `app-core.css` | 170.2 | 53 | 108 | Inter, IBM Plex Mono |
| `css/attendance_ui.css` | `app-core.css` | 95.2 | 11 | 273 | Inter, IBM Plex Mono |
| `css/sidebar-shell.css` | `app-core.css` | 40.8 | 0 | 24 | Inter, IBM Plex Mono, Roboto |
| `css/header.css` | `app-core.css` | 17.0 | 4 | 5 | Inter |
| `css/navigation.css` | `app-core.css` | 14.6 | 2 | 4 | Inter |
| `css/app-updates.css` | `app-core.css` | 3.9 | 0 | 4 | Inter |
| `css/payroll-redesign.css` | `features/payroll.css` | 195.2 | 22 | 57 | Inter |
| `css/mini-attendance-onboarding.css` | `features/mini-import.css` | 111.8 | 9 | 218 | Inter, IBM Plex Sans, IBM Plex Mono |
| `css/personnel.css` | `features/personnel.css` | 61.3 | 0 | 36 | Inter |
| `css/loan-account.css` | `features/loans.css` | 54.0 | 0 | 13 | Inter |
| `css/project-management.css` | `features/projects-p2p.css` | 50.9 | 0 | 31 | Inter, IBM Plex Mono |
| `css/maintenance.css` | `features/projects-p2p.css` | 26.1 | 2 | 1 | Inter, IBM Plex Sans, IBM Plex Mono |
| `css/p2p-transfer.css` | `features/projects-p2p.css` | 15.7 | 0 | 9 | Inter, IBM Plex Sans, IBM Plex Mono |
| `css/voice-mvp.css` | `features/voice-notes.css` | 35.6 | 0 | 22 | Inter, IBM Plex Sans, IBM Plex Mono |
| `css/voice-settings.css` | `features/voice-notes.css` | 19.5 | 0 | 4 | Inter, IBM Plex Sans, IBM Plex Mono |
| `css/notes-center.css` | `features/voice-notes.css` | 4.5 | 0 | 0 | Inter |
| `css/pettycash-screen.css` | `features/pettycash.css` | 28.7 | 0 | 3 | Inter |
| `css/pettycash-camera.css` | `features/pettycash.css` | 26.9 | 0 | 2 | Inter |
| `css/settings.css` | `features/settings.css` | 20.2 | 3 | 14 | Inter, IBM Plex Mono |
| `css/nfc-test.css` | `features/settings.css` | 7.4 | 0 | 4 | Inter, IBM Plex Mono |
| `css/firebase-diagnostics-lab.css` | `features/diagnostics.css` | 18.5 | 0 | 3 | Inter |
| `css/employee_profile.css` | `features/profile.css` | 8.8 | 6 | 34 | Inter |
| `css/onboarding-v2.css` | `features/onboarding.css` | 4.5 | 0 | 38 | — |
| **Total (`23` hojas)** | `app-core` (`341.7 KB`) + `11` features (`689.7 KB`) | **1,031.4 KB** | **112** | **907** | `0` `.woff2` locales |

---

## Comparativa Antes vs Después *(Completar al cierre del Run 3)*

| Métrica | Antes (Baseline `8fb1df03`) | Después (`feat/auditoria-ui-run-03`) | Delta |
| :--- | :---: | :---: | :---: |
| Hojas CSS cargadas al abrir `dist/index.html` | `23` + `1` Google Fonts (`24`) | — | — |
| Peso CSS total en `dist/` | `1,031.4 KB` | — | — |
| Peso CSS inicial al arrancar (`app-core.css`) | `1,031.4 KB` | — | — |
| Peticiones externas Google Fonts (`fonts.googleapis/gstatic`) | Sí (`Inter`) | — | — |
| `transition: all` en `css/*.css` | `112` | — | — |
| `!important` en `css/*.css` | `907` | — | — |
| Referencias `'Roboto'` | `1` | — | — |

---

## Sub-runs `3A` – `3D` *(Completar al ejecutar)*

### Sub-run 3A — Tokens OKLCH, Fuentes Offline y Limpieza Tipográfica
### Sub-run 3B — Arquitectura `@layer`, Cero `transition: all` y Reducción `!important`
### Sub-run 3C — Bundle/Split CSS (`app-core.css` + `features/*.css`), `LazyCss.js` y PWA
### Sub-run 3D — Guard `Run3CssArchitecture`, Validación Chromium (`16/16` + Offline) y Cierre

---

## Matriz de Trazabilidad Bidireccional (`REQ-R3*`)

| Requisito SDD | Implementación en Producción | Verificación | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R3A-01` Fuentes offline `IBM Plex Sans`/`Mono` + OFL | `fonts/*.woff2`, `THIRD_PARTY_NOTICES.md` | `Run3CssArchitecture.test.js` | ⏳ |
| `REQ-R3A-02` `css/tokens.css` OKLCH y `--font-*` | `css/tokens.css` | `Run3CssArchitecture.test.js` | ⏳ |
| `REQ-R3A-03` Retirar Google Fonts e unificar tipografía | `index.html`, `css/*.css` | `Run3CssArchitecture.test.js` | ⏳ |
| `REQ-R3A-04` Secundarias HTML limpias + CSP | `index.html`, `privacy.html`, `delete-account.html` | `Run2CspCompliance.test.js` | ⏳ |
| `REQ-R3B-01` Orden `@layer` y paridad visual | `css/tokens.css`, `css/*.css` | Chromium CI (`16/16`) | ⏳ |
| `REQ-R3B-02` Cero `transition: all` (`112 → 0`) | `css/*.css` | `Run3CssArchitecture.test.js` | ⏳ |
| `REQ-R3B-03` Reducción segura `!important` | `css/*.css` | Inventario Script-First + Chromium CI | ⏳ |
| `REQ-R3C-01` `LazyCss.js` + split `app-core` / `features/*` | `scripts/build.cjs`, `js/modules/utils/LazyCss.js`, módulos UI | `LazyCss.test.js`, `BuildScript.test.js` | ⏳ |
| `REQ-R3C-02` `dist/index.html` optimizado (1 CSS + ahorro KB) | `scripts/build.cjs` | `BuildScript.test.js`, `Run3CssArchitecture.test.js` | ⏳ |
| `REQ-R3C-03` Coherencia `sw.js`, `sw-precache.cjs` y `.woff2` | `sw.js`, `scripts/sw-precache.cjs` | `ServiceWorkerPrecacheManifest.test.js`, `test:pwa-launch` | ⏳ |
| `REQ-R3C-04` Migración 4 suites + 2 scripts Chromium | Tests acoplados + `check-pwa-launch.cjs` + `check-app-updates.cjs` | `npm test`, `test:pwa-launch`, `test:app-updates` | ⏳ |
| `REQ-R3D-01` Suite guard `Run3CssArchitecture.test.js` | `js/tests/Run3CssArchitecture.test.js` | `npm test` | ⏳ |
| `REQ-R3D-02` `0` requests Google Fonts + `0` CSP violations en Chromium | `dist/` + `_headers` | Chromium real + `HeadersFileTests.js` | ⏳ |
| `REQ-R3D-03` Suite completa, `lint:state`, `release` y `16/16` Chromium | `AppVersion.js` (`v1.7.173`), `app-release.json` | CI completo | ⏳ |
