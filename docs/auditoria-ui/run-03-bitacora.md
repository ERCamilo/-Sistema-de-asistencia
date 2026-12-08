# Run 3 — Bitácora: Fuentes Offline, `@layer` y Bundle/Split CSS `3-C` (`#426`)

> **Estado actual:** 🚧 **Entregado en [PR #453](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/453). Correcciones de revisión preparadas localmente** sobre rama `feat/auditoria-ui-run-03` (base `pre-produccion` @ `8fb1df03`, `v1.7.172`). Decisión **#3 = `3-C`** bloqueada por el usuario.

| Campo | Valor |
|---|---|
| Unidad | Run 3 — Sub-runs `3A`, `3B`, `3C`, `3D` |
| Rama | `feat/auditoria-ui-run-03` (base y destino PR: `pre-produccion`) |
| Spec SDD | `openspec/changes/auditoria-ui-run-03/` |
| Issue principal | `#426` (índice `#439`) |
| Sub-issues delegados | [#449](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/449), [#450](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/450), [#451](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/451), [#452](https://github.com/ERCamilo/-Sistema-de-asistencia/issues/452) |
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

## Comparativa antes y después

| Métrica | Antes (`8fb1df03`) | Después | Delta |
|---|---:|---:|---:|
| Hojas CSS iniciales de `dist/index.html` | 23 locales + 1 Google Fonts | 1 local | −23 |
| Peso CSS total de `dist/` | 1,056,186 B (1,031.4 KiB) | 776,361 B (758.2 KiB) | −26.5% |
| Peso CSS inicial | 1,056,186 B (1,031.4 KiB) | 221,402 B (216.2 KiB) | −79.0% |
| Fuentes WOFF2 locales | 0 | 7 | +7 |
| Peticiones a Google Fonts | Sí (Inter) | 0 en Chromium | Eliminadas |
| `transition: all` en `css/*.css` | 112 | 0 | −112 |
| `!important` en `css/*.css` | 907 | 903 | −4 |
| Referencias a Roboto en `css/*.css` | 1 | 0 | −1 |

El CSS inicial bajó un 79%. La minificación redujo el CSS total un 26.5%. La meta orientativa del 55% total quedó pendiente con el alcance actual de preservación de estilos.

### `!important` por hoja

| Hoja | Antes | Después |
|---|---:|---:|
| `app-updates.css` | 4 | 4 |
| `attendance_ui.css` | 273 | 273 |
| `employee_profile.css` | 34 | 34 |
| `firebase-diagnostics-lab.css` | 3 | 3 |
| `header.css` | 5 | 5 |
| `loan-account.css` | 13 | 13 |
| `maintenance.css` | 1 | 1 |
| `mini-attendance-onboarding.css` | 218 | 218 |
| `navigation.css` | 4 | 1 |
| `nfc-test.css` | 4 | 3 |
| `notes-center.css` | 0 | 0 |
| `onboarding-v2.css` | 38 | 38 |
| `p2p-transfer.css` | 9 | 9 |
| `payroll-redesign.css` | 57 | 57 |
| `personnel.css` | 36 | 36 |
| `pettycash-camera.css` | 2 | 2 |
| `pettycash-screen.css` | 3 | 3 |
| `project-management.css` | 31 | 31 |
| `settings.css` | 14 | 14 |
| `sidebar-shell.css` | 24 | 24 |
| `styles.css` | 108 | 108 |
| `tokens.css` | 0 | 0 |
| `voice-mvp.css` | 22 | 22 |
| `voice-settings.css` | 4 | 4 |

---

## Sub-runs `3A` – `3D`

### Sub-run 3A — Tokens OKLCH, Fuentes Offline y Limpieza Tipográfica

Se publicaron siete archivos WOFF2 Latin de Fontsource y sus avisos SIL OFL 1.1. Se movieron los tokens compartidos a `css/tokens.css`. El validador pasó de 0 fuentes a 7 y Chromium cargó Sans y Mono tras recargar offline.

### Sub-run 3B — Arquitectura `@layer`, Cero `transition: all` y Reducción `!important`

Las hojas usan las capas declaradas en `tokens.css`. Las 112 transiciones ahora enumeran propiedades. Se retiraron tres prioridades de selección de texto en navegación y una de margen en NFC, manteniendo las 17 reglas de hover que compiten con estilos inline. Se acotó el padding genérico de tablas móviles para que el resumen de Nómina conserve filas de 53 px y controles de 44 px.

### Sub-run 3C — Bundle/Split CSS (`app-core.css` + `features/*.css`), `LazyCss.js` y PWA

El build usa esbuild y produce el núcleo más 11 hojas diferidas. Dev mantiene las 24 hojas fuente enlazadas. Las cuatro suites acopladas pasaron por Verde → Rojo → Verde. Se actualizaron también los contratos de Mini y P2P que buscaban sus hojas en la lista estática. El manifiesto toma los CSS y las fuentes desde el HTML y el build, con 562 entradas dev y 28 en producción.

### Sub-run 3D — Guard `Run3CssArchitecture`, Validación Chromium (`16/16` + Offline) y Cierre

La última ejecución de Jest aprobó 775 suites y 8,047 pruebas. Chromium aprobó las 16 comprobaciones del workflow. Se usó Chrome 153.0.8010.36 desde la caché de Puppeteer de A2, dado que `/usr/bin/google-chrome` no está instalado allí. En `dist/` con `_headers`, el arranque y la navegación offline por Personal, Nómina, Préstamos, Caja Chica, Ajustes y Reconciliación registraron 0 peticiones a Google Fonts y 0 infracciones de CSP en scripts y fuentes. `lint:state` se mantuvo en 332/336.


---

## Matriz de Trazabilidad Bidireccional (`REQ-R3*`)

| Requisito SDD | Implementación en Producción | Verificación | Estado |
| :--- | :--- | :--- | :---: |
| `REQ-R3A-01` Fuentes offline `IBM Plex Sans`/`Mono` + OFL | `fonts/*.woff2`, `THIRD_PARTY_NOTICES.md` | `Run3CssArchitecture.test.js` | ✅ |
| `REQ-R3A-02` `css/tokens.css` OKLCH y `--font-*` | `css/tokens.css` | `Run3CssArchitecture.test.js` | ✅ |
| `REQ-R3A-03` Retirar Google Fonts e unificar tipografía | `index.html`, `css/*.css` | `Run3CssArchitecture.test.js` | ✅ |
| `REQ-R3A-04` Secundarias HTML limpias + CSP | `index.html`, `privacy.html`, `delete-account.html` | `Run2CspCompliance.test.js` | ✅ |
| `REQ-R3B-01` Orden `@layer` y paridad visual | `css/tokens.css`, `css/*.css` | Chromium CI (`16/16`) | ✅ |
| `REQ-R3B-02` Cero `transition: all` (`112 → 0`) | `css/*.css` | `Run3CssArchitecture.test.js` | ✅ |
| `REQ-R3B-03` Reducción segura `!important` | `css/*.css` | Inventario Script-First + Chromium CI | ✅ |
| `REQ-R3C-01` `LazyCss.js` + split `app-core` / `features/*` | `scripts/build.cjs`, `js/modules/utils/LazyCss.js`, módulos UI | `LazyCss.test.js`, `BuildScript.test.js` | ✅ |
| `REQ-R3C-02` `dist/index.html` optimizado (1 CSS + ahorro KB) | `scripts/build.cjs` | `BuildScript.test.js`, `Run3CssArchitecture.test.js` | ✅ |
| `REQ-R3C-03` Coherencia `sw.js`, `sw-precache.cjs` y `.woff2` | `sw.js`, `scripts/sw-precache.cjs` | `ServiceWorkerPrecacheManifest.test.js`, `test:pwa-launch` | ✅ |
| `REQ-R3C-04` Migración 4 suites + 2 scripts Chromium | Tests acoplados + `check-pwa-launch.cjs` + `check-app-updates.cjs` | `npm test`, `test:pwa-launch`, `test:app-updates` | ✅ |
| `REQ-R3D-01` Suite guard `Run3CssArchitecture.test.js` | `js/tests/Run3CssArchitecture.test.js` | `npm test` | ✅ |
| `REQ-R3D-02` `0` requests Google Fonts + `0` CSP violations en Chromium | `dist/` + `_headers` | Chromium real + `HeadersFileTests.js` | ✅ |
| `REQ-R3D-03` Suite completa, `lint:state`, `release` y `16/16` Chromium | `AppVersion.js` (`v1.7.173`), `app-release.json` | Release verificado contra `HEAD` en `bd6f354b`. CI y Chromium aprobados para ese commit | ✅ |

## Día del Juicio

El usuario autorizó dos jueces GPT Luna en paralelo. En la primera ronda los jueces pidieron dejar explícitos el chequeo de release posterior al commit y el objetivo de reducción total. El 55% sigue siendo la meta de optimización. Se redujo el CSS inicial un 79% y el total un 26.5%. El control de release sobre el índice aprueba el candidato `v1.7.173`. La comprobación contra el nuevo `HEAD` se ejecuta tras el commit autorizado, antes de publicar.

Una comprobación adicional abrió Reconciliación directamente en Chromium y reprodujo que el modal no solicitaba su CSS si el banner no se había renderizado. Se agregó la carga al punto de apertura del modal. La misma prueba en rojo volvió a verde tras recargar la app offline. Se cubrieron también las entradas directas de reproducción y almacenamiento de Voz. Ningún cambio de esta ronda modificó el CSS compilado.

Los dos jueces aprobaron el candidato pre-commit en la segunda ronda. La repetición sobre el candidato final pasó 16/16 comprobaciones de Chromium. La prueba específica de Reconciliación confirmó offline que el modal abre sin enlace previo y que `projects-p2p.css` tiene reglas cargadas. Durante la segunda ronda quedó pendiente comprobar la entrada directa de Voz y terminar cuatro checks del workflow. La batería completa terminó en verde. Al abrir la gestión de grabaciones y activar la entrada de audio de préstamos sin un enlace previo, Chromium cargó `voice-notes.css` offline. La prueba de Préstamos verificó la carga del CSS con una sesión sin autenticar. El usuario autorizó el commit y su publicación en el [PR #453](https://github.com/ERCamilo/-Sistema-de-asistencia/pull/453) hacia `pre-produccion`.

## Revisión del Coordinador-Verificador

La revisión de `bd6f354b` detectó cargas de estilos faltantes en Duplicados de Personal, NFC desde el editor, Nueva Obra y la revisión de altas de Mini. Se añadió la solicitud de CSS a los puntos de entrada y se movió `@property --cloud-angle` al nivel raíz. Se agregaron seis pruebas que fallaron antes de las correcciones y pasaron después. Chromium en `dist/` confirmó la carga de las hojas en Duplicados, el editor NFC y Nueva Obra al abrirlos directamente sin conexión. El registro del ángulo aparece al nivel raíz del CSS compilado. Una propuesta sintética de altas de Mini también solicitó y cargó su CSS offline en Chromium. La apertura del diálogo NFC y la entrega de la propuesta al módulo de revisión se verificaron en Jest.

La suite completa de la actualización aprobó 776 suites y 8,053 pruebas. La batería de Chromium aprobó las 16 comprobaciones. El build, el precache y el verificador Script-First pasaron. El guard de estado mantuvo 332/336. El hook exige una versión nueva para el commit correctivo. Se preparó `v1.7.174` con su propia entrada en el changelog y el historial intacto. La publicación requiere autorización y el control de release contra el nuevo `HEAD`.
