/**
 * Service Worker — Control de Asistencia v1.6.7
 * Estrategia: App Shell + Stale While Revalidate
 *
 * CACHE_VERSION: Se bumpa automáticamente en cada commit (pre-commit hook).
 * Formato: YYYY.MMDD.HHmm — NO editar manualmente.
 */

const CACHE_VERSION = '2027.0102.110913'
const CACHE_NAME = `asistencia-v${CACHE_VERSION}`;

// Grafo completo de módulos de arranque, generado por scripts/sw-precache.cjs
// (npm run sw:precache). Define self.SW_PRECACHE_MANIFEST. Se versiona con el
// build para que la actualización del SW nunca reutilice un manifiesto viejo
// desde la caché HTTP.
importScripts(`./sw-precache-manifest.js?v=${CACHE_VERSION}`);

// Red lenta ("lie-fi" en obra): pasado este límite, si hay copia en caché se
// sirve la copia y la red sigue refrescando el caché en segundo plano.
const NETWORK_TIMEOUT_MS = 3500;
// Una respuesta que tarda más que esto, aunque llegue a tiempo, delata una red
// lenta: el arranque espera a la red en cada nivel del árbol de imports (~7),
// así que a 1.5 s por petición tardaba ~11 s. Las peticiones siguientes salen
// del caché.
const SLOW_RESPONSE_MS = 1000;
// Tras un timeout o un fallo de red, el resto del arranque sale directo del
// caché durante esta ventana: todas las piezas vienen del mismo caché (mismo
// build) y no se paga el límite de espera por cada uno de los ~370 módulos.
const DEGRADED_WINDOW_MS = 30000;
let networkDegradedUntil = 0;

// ─────────────────────────────────────────────
// Assets que conforman el "shell" de la app.
// Se cachean en el evento install (precache).
// ─────────────────────────────────────────────
const APP_SHELL = [
    './',
    './index.html',
    './manifest.json',
    './icon.svg',
    './mini-app-icon.svg',
    './icon-144.png',
    './icon-192.png',
    './icon-512.png',

    // CSS
    './css/styles.css',
    './css/header.css',
    './css/navigation.css',
    './css/attendance_ui.css',
    './css/employee_profile.css',
    './css/onboarding-v2.css',
    './css/mini-attendance-onboarding.css',
    './css/p2p-transfer.css',
    './css/project-management.css',
    './css/maintenance.css',
    './css/sidebar-shell.css',
    './css/personnel.css',
    './css/payroll-redesign.css',
    './css/loan-account.css',
    './css/settings.css',

    // JS principal
    './js/boot-loader.js',
    './js/app.js',
    './js/vendor/qrcode.js',
    './js/p2p/P2PCore.js',
    './js/p2p/P2PPairing.js',
    './js/modules/features/p2p/P2PPeerAliasStore.js',
    './js/modules/features/p2p/P2PActivityStore.js',
    './js/modules/features/p2p/P2PRosterUI.js',
    './js/modules/features/p2p/P2PPresenceManager.js',
    './js/modules/features/p2p/P2PAttendanceBridge.js',
    './js/modules/features/p2p/P2PSuccessFeedback.js',
    // Static module dependencies required by the current SA roster flow.
    './js/modules/features/projects/ProjectsUI.js',
    './js/modules/features/projects/ProjectListUI.js',
    './js/modules/features/projects/ProjectCreateUI.js',
    './js/modules/features/projects/ProjectSetupService.js',
    './js/modules/features/projects/ProjectContext.js',
    './js/modules/features/projects/ProjectStore.js',
    './js/modules/features/projects/Project.js',
    './js/modules/features/projects/ProjectNames.js',
    './js/modules/features/projects/ProjectDuplicateCandidates.js',
    './js/modules/features/projects/ProjectCatalogSync.js',
    './js/modules/features/projects/DefaultProject.js',
    './js/modules/features/projects/EntityProjectScope.js',
    './js/modules/features/export/SaMiniRosterExport.js',
    './js/modules/features/export/ExportMenuService.js',
    './js/modules/config/FeatureFlags.js',
    './js/modules/services/CrossTabLock.js',
    './js/modules/services/SaveStatsExtras.js',
    './js/modules/services/RecordKey.js',
    './js/modules/services/EmployeePhotoCache.js',
    './js/modules/utils/AttendanceHours.js',

    // Core
    './js/modules/core/AppState.js',
    './js/modules/core/Connectivity.js',
    './js/modules/core/Events.js',
    './js/modules/core/ModalManager.js',
    './js/modules/core/PWA.js',
    './js/modules/core/Performance.js',
    './js/modules/core/RenderManager.js',
    './js/modules/core/Workers.js',

    // Config
    './js/modules/config/Config.js',

    // Components
    './js/modules/components/BadgeComponent.js',
    './js/modules/components/CalendarPickerComponent.js',
    './js/modules/components/ComponentBase.js',
    './js/modules/components/FormComponent.js',
    './js/modules/components/Modal.js',
    './js/modules/components/Notification.js',
    './js/modules/components/SearchComponent.js',
    './js/modules/components/StatCardComponent.js',
    './js/modules/components/SystemAlertsManager.js',
    './js/modules/components/TabComponent.js',
    './js/modules/components/TableComponent.js',
    './js/modules/components/TooltipComponent.js',
    './js/modules/components/VirtualScroll.js',

    // Services
    './js/modules/services/DataService.js',
    './js/modules/services/ExportService.js',
    './js/modules/services/FirebaseService.js',
    './js/modules/services/IndexedDBService.js',
    './js/modules/features/payroll/ActivePayrollSettings.js',
    './js/modules/features/payroll/PayrollClosureBackup.js',
    './js/modules/features/payroll/PayrollClosureMerge.js',
    './js/modules/features/payroll/PayrollClosure.js',
    './js/modules/services/InstallPromptManager.js',
    './js/modules/services/OfflineManager.js',
    './js/modules/services/PersistenceService.js',
    './js/modules/services/ScrollService.js',
    './js/modules/services/StorageService.js',
    './js/modules/services/ValidationService.js',
    './js/modules/services/AuthStartupGuard.js',
    './js/modules/services/AttendanceSubmissionInboxStore.js',
    './js/modules/services/index.js',

    // Utils
    './js/modules/utils/Constants.js',
    './js/modules/utils/DOMDiff.js',
    './js/modules/utils/DateManagers.js',
    './js/modules/utils/DateUtils.js',
    './js/modules/utils/Debug.js',
    './js/modules/utils/Formatters.js',
    './js/modules/utils/Helpers.js',
    './js/modules/utils/LazyLoader.js',
    './js/modules/utils/LegacyMigrator.js',
    './js/modules/utils/MemoCache.js',
    './js/modules/utils/Performance.js',
    './js/modules/utils/UndoManager.js',
    './js/modules/utils/WebWorkerPool.js',

    // UI
    './js/modules/ui/AttendanceHandlers.js',
    './js/modules/ui/AttendanceUI.js',
    './js/modules/ui/Header.js',
    './js/modules/ui/IconSystem.js',
    './js/modules/ui/MaintenanceUI.js',
    './js/modules/ui/DuplicatesScreen.js',
    './js/modules/ui/DuplicatesScreenBoot.js',
    './js/modules/ui/ModalManager.js',
    './js/modules/ui/QuickViewComponents.js',
    './js/modules/ui/RestoreUI.js',
    './js/modules/ui/SettingsUI.js',
    './js/modules/ui/SyncUI.js',
    './js/modules/ui/VirtualScroll.js',
    './js/modules/ui/components/CalendarView.js',
    './js/modules/ui/components/EmployeeFloatingCard.js',
    './js/modules/ui/modals/AdvancedAttendanceModal.js',
    './js/modules/ui/modals/EmployeeModal.js',
    './js/modules/features/profile/EmployeeProfileModal.js',
    './js/modules/features/profile/ProfileTabs.js',
    './js/modules/features/profile/index.js',
    './js/modules/ui/modals/LeaderModal.js',
    './js/modules/ui/modals/MiniAttendanceImportModal.js',
    './js/modules/ui/MiniAttendanceReviewViewModel.js',
    './js/modules/services/MiniAttendanceAliasStore.js',
    './js/modules/ui/modals/PositionModal.js',
    './js/modules/ui/onboarding/OnboardingPreview.js',
    './js/modules/ui/settings/SettingsTestsTab.js',

    // Features
    './js/modules/features/analytics/AnalyticsUI.js',
    './js/modules/features/analytics/ChartService.js',
    './js/modules/features/attendance/Attendance.js',
    './js/modules/features/attendance/AttendanceService.js',
    './js/modules/features/attendance/AttendanceConsolidation.js',
    './js/modules/features/attendance/HolidayService.js',
    './js/modules/features/attendance/MiniAttendanceDraft.js',
    './js/modules/features/attendance/MiniAttendanceImportService.js',
    './js/modules/features/attendance/MiniImportDateGuard.js',
    './js/modules/features/attendance/MiniAttendanceParser.js',
    './js/modules/features/employees/Employee.js',
    './js/modules/features/employees/EmployeeDuplicateService.js',
    './js/modules/features/employees/DuplicateGroups.js',
    './js/modules/features/employees/EmployeeMergeRegistry.js',
    './js/modules/features/employees/EmployeeNumberIdentity.js',
    './js/modules/features/employees/EmployeesUI.js',
    './js/modules/features/employees/Leader.js',
    './js/modules/features/employees/Position.js',
    './js/modules/features/payroll/PayrollFactors.js',
    './js/modules/features/payroll/PayrollService.js',
    './js/modules/features/payroll/PayrollUI.js',
    './js/modules/features/payroll/PayrollClosureLiveSyncStartup.js',
    './js/modules/features/stats/EmployeeStatsService.js',

    // Data
    './js/modules/data/DemoSeed.js',
    './js/modules/data/firebase.js',

    // Screenshots (manifest)
    './screenshots/screenshot_1_attendance.png',
    './screenshots/screenshot_2_personal.png',
    './screenshots/screenshot_3_reportes.png',
    './screenshots/screenshot_4_nomina.png',
    './screenshots/screenshot_5_weekly.png'
];

// APP_SHELL aporta íconos, estilos, páginas y capturas; el JavaScript sale SOLO
// del manifiesto generado, que es el grafo exacto que carga este despliegue:
// los módulos sueltos en desarrollo, o el paquete js/app.js en producción
// (npm run build). Sin el grafo completo, tras cada deploy la app no podía
// arrancar offline hasta una segunda visita; con la lista fija de módulos, el
// paquete obligaría a descargar ~130 archivos que ya no se usan.
const PRECACHE_URLS = [...new Set([
    ...APP_SHELL.filter((url) => !url.endsWith('.js')),
    ...(self.SW_PRECACHE_MANIFEST || [])
])];

// Refresh the app shell without deleting user media or other caches.
let refreshedUntil = 0, refreshedCache = '';
async function getFreshShellResponse(request, storage, cacheName, now = Date.now()) {
  if (cacheName !== refreshedCache || now >= refreshedUntil) return undefined;
  return (await storage.open(cacheName)).match(request, { ignoreSearch: request.mode === 'navigate' });
}
async function refreshAppShell(options) {
  const scope = new URL(options.scope);
  const urls = [...new Set(options.assets.map(asset => {
    const url = new URL(asset, scope);
    if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) throw new Error('Asset outside app scope');
    return url.href;
  }))];
  const controller = new AbortController();
  const cancel = () => controller.abort();
  options.signal?.addEventListener('abort', cancel, { once: true });
  if (options.signal?.aborted) controller.abort();
  let completed = 0;
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60000);
  const stamp = options.stamp ?? Date.now();
  try {
    // Download everything before changing a working offline cache.
    const responses = await Promise.all(urls.map(async canonical => {
      const fresh = new URL(canonical); fresh.searchParams.set('__v', String(stamp));
      const fetchAsset = options.fetcher;
      const response = await fetchAsset(fresh.href, { cache: 'reload', credentials: 'same-origin', signal: controller.signal });
      if (!response.ok) throw new Error('Shell download failed: ' + canonical);
      const type = response.headers.get('Content-Type') || '';
      if ((fresh.pathname.endsWith('.js') && !/(?:java|ecma)script/i.test(type)) ||
          (fresh.pathname.endsWith('.css') && !/text\/css/i.test(type))) throw new Error('Invalid shell content: ' + canonical);
      await response.clone().arrayBuffer();
      if (controller.signal.aborted) throw new Error('Shell preparation cancelled');
      options.onProgress?.(++completed, urls.length);
      return response;
    }));
    const cache = await options.storage.open(options.cacheName);
    for (let i = 0; i < urls.length; i++) {
      if (controller.signal.aborted) throw new Error('Shell preparation cancelled');
      await cache.put(urls[i], responses[i]);
    }
    const keep = new Set(urls);
    for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
    // Keep this reload on the verified shell, even if the CDN's canonical URL is stale.
    if (options.activate !== false) { refreshedCache = options.cacheName; refreshedUntil = Date.now() + 60000; }
    return urls.length;
  } catch (error) {
    controller.abort();
    throw error;
  } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', cancel); }
}


// Prepared shells are isolated until the user confirms activation.
const SHELL_STATE_CACHE = 'asistencia-shell-state-v1';
const preparations = new Map();
let selectedShellState = null, selectedShellLoaded = false;
const shellMetaUrl = () => new URL('./__sa_shell_state__', self.registration.scope).href;
const shellMarkerUrl = () => new URL('./__sa_prepared_shell__', self.registration.scope).href;
const shellUrls = () => PRECACHE_URLS.map(asset => new URL(asset, self.registration.scope).href);
const ownsShellName = name => typeof name === 'string' && name.startsWith('asistencia-v');

async function readSelectedShell() {
    if (selectedShellLoaded) return selectedShellState;
    try {
        const response = await (await caches.open(SHELL_STATE_CACHE)).match(shellMetaUrl());
        selectedShellState = response ? JSON.parse(await response.text()) : null;
    } catch (_) { selectedShellState = null; }
    selectedShellLoaded = true;
    return selectedShellState;
}
async function writeSelectedShell(value) {
    await (await caches.open(SHELL_STATE_CACHE)).put(shellMetaUrl(),
        new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
    selectedShellState = value; selectedShellLoaded = true;
}
function hasValidShellContent(url, response) {
    const pathname = new URL(url, self.registration.scope).pathname;
    const type = response.headers.get('Content-Type') || '';
    return !((pathname.endsWith('.js') && !/(?:java|ecma)script/i.test(type))
        || (pathname.endsWith('.css') && !/text\/css/i.test(type)));
}
async function isCompleteShell(cacheName, version) {
    if (!ownsShellName(cacheName)) return false;
    const cache = await caches.open(cacheName);
    const release = await cache.match(new URL('./app-release.json', self.registration.scope).href);
    if (!release) return false;
    try { if (JSON.parse(await release.text()).version !== version) return false; } catch (_) { return false; }
    for (const url of shellUrls()) {
        const response = await cache.match(url);
        if (!response || !hasValidShellContent(url, response)) return false;
    }
    return true;
}
async function getSelectedShellResponse(request, event) {
    const state = await readSelectedShell();
    if (!state || state.owner !== CACHE_VERSION) return undefined;
    const pin = request.mode === 'navigate' ? null : state.pins?.find(item => item.id === event?.clientId);
    const cache = await caches.open(pin?.cacheName || state.cacheName);
    return cache.match(request, { ignoreSearch: request.mode === 'navigate' });
}
async function prepareApplicationShell(data, port, signal) {
    if (!/^\d+\.\d+\.\d+$/.test(data.version)) throw new Error('Versión inválida.');
    if (signal.aborted) throw new Error('Preparación cancelada.');
    let cacheName;
    if (!data.force && data.reuseInstalled && await isCompleteShell(CACHE_NAME, data.version)) {
        cacheName = CACHE_NAME;
    } else {
        cacheName = CACHE_NAME + '-prepared-' + data.version + '-' + String(data.token).replace(/[^a-zA-Z0-9-]/g, '');
        let lastProgress = -1;
        try {
            await refreshAppShell({
                assets: PRECACHE_URLS, scope: self.registration.scope, cacheName, storage: caches, fetcher: fetch,
                timeoutMs: 40000, activate: false, signal, stamp: CACHE_VERSION + '-' + data.token,
                onProgress: (completed, total) => {
                    const step = Math.floor(completed * 10 / total);
                    if (step !== lastProgress) {
                        lastProgress = step;
                        port.postMessage({ type: 'progress', completed, total, message: 'Preparando archivos: ' + completed + ' de ' + total + '…' });
                    }
                }
            });
            if (signal.aborted || !await isCompleteShell(cacheName, data.version)) throw new Error('Los archivos aún no corresponden a esta versión.');
        } catch (error) { await caches.delete(cacheName); throw error; }
    }
    if (signal.aborted) throw new Error('Preparación cancelada.');
    await (await caches.open(cacheName)).put(shellMarkerUrl(),
        new Response(JSON.stringify({ version: data.version, owner: CACHE_VERSION }), { headers: { 'Content-Type': 'application/json' } }));
    return { ok: true, version: data.version, cacheName };
}
async function activateApplicationShell(data) {
    if (!(data.cacheName === CACHE_NAME || data.cacheName?.startsWith(CACHE_NAME + '-prepared-'))) throw new Error('Archivos de otra actualización.');
    const marker = await (await caches.open(data.cacheName)).match(shellMarkerUrl());
    const prepared = marker ? JSON.parse(await marker.text()) : null;
    if (!prepared || prepared.owner !== CACHE_VERSION || prepared.version !== data.version
        || !await isCompleteShell(data.cacheName, data.version)) throw new Error('La copia preparada ya no está disponible. Reintenta.');
    const previous = await readSelectedShell();
    const clients = typeof self.clients.matchAll === 'function' ? await self.clients.matchAll({ type: 'window', includeUncontrolled: true }) : [];
    const pins = clients.filter(client => {
        try { return client.url.startsWith(self.registration.scope); } catch (_) { return false; }
    }).map(client => ({
        id: client.id, cacheName: previous?.pins?.find(pin => pin.id === client.id)?.cacheName
            || (ownsShellName(data.previousCacheName) ? data.previousCacheName : null)
    })).filter(pin => pin.cacheName && pin.cacheName !== data.cacheName);
    await writeSelectedShell({ owner: CACHE_VERSION, version: data.version, cacheName: data.cacheName, pins });
    return { ok: true };
}
function isUiAsset(url) {
    const scope = new URL(self.registration.scope), target = new URL(url, scope);
    if (target.origin !== scope.origin || !target.pathname.startsWith(scope.pathname)) return false;
    if (shellUrls().some(asset => new URL(asset).pathname === target.pathname)) return true;
    const relative = target.pathname.slice(scope.pathname.length);
    return /^(?:js\/.*\.js|css\/.*\.css|screenshots\/.*|__sa_prepared_shell__)$/.test(relative);
}
async function confirmApplicationShell(version, sourceId) {
    const state = await readSelectedShell();
    if (!state || state.owner !== CACHE_VERSION || state.version !== version) return { ok: true };
    const clients = typeof self.clients.matchAll === 'function' ? await self.clients.matchAll({ type: 'window', includeUncontrolled: true }) : [];
    const liveIds = new Set(clients.map(client => client.id));
    const pins = (state.pins || []).filter(pin => pin.id !== sourceId && liveIds.has(pin.id));
    await writeSelectedShell({ ...state, pins });
    const keep = new Set([state.cacheName, ...pins.map(pin => pin.cacheName)]);
    for (const name of await caches.keys()) {
        if (!ownsShellName(name) || keep.has(name)) continue;
        const cache = await caches.open(name);
        // Preserve runtime media even if an old worker placed it in its UI cache.
        for (const request of await cache.keys()) if (isUiAsset(request.url || request)) await cache.delete(request);
        if (!(await cache.keys()).length) await caches.delete(name);
    }
    return { ok: true };
}

// CDNs externos (se cachean en runtime, no en precache)
const CDN_HOSTS = [
    'fonts.googleapis.com',
    'fonts.gstatic.com',
    'cdn.jsdelivr.net',
    'cdnjs.cloudflare.com'
];

// Dominios de Firebase (nunca cachear — son API calls dinámicas)
const FIREBASE_HOSTS = [
    'firestore.googleapis.com',
    'identitytoolkit.googleapis.com',
    'securetoken.googleapis.com',
    'apis.google.com',
    'www.googleapis.com',
    'firebase.googleapis.com',
    'firebaseinstallations.googleapis.com'
];

// ─────────────────────────────────────────────
// INSTALL: Precachear el app shell
// ─────────────────────────────────────────────
self.addEventListener('install', (event) => {
    console.log(`[SW] Instalando v${CACHE_VERSION}`);
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => {
                // Usar addAll con manejo de errores por archivo individual
                // para que un 404 en un archivo no rompa todo el precache
                // 'no-cache': revalidar con el servidor para que el precache
                // corresponda a este build y no a una copia de la caché HTTP.
                return Promise.allSettled(
                    PRECACHE_URLS.map((url) =>
                        cache.add(new Request(url, { cache: 'no-cache' })).catch((err) => {
                            console.warn(`[SW] No se pudo cachear: ${url}`, err.message);
                        })
                    )
                );
            })
            .then(async () => {
                const cache = await caches.open(CACHE_NAME);
                const critical = [...(self.SW_PRECACHE_MANIFEST || []), './index.html', './'];
                for (const url of critical) {
                    const response = await cache.match(url);
                    if (!response || !hasValidShellContent(url, response)) throw new Error('Missing application file: ' + url);
                }
                console.log(`[SW] App shell cacheado`);
                // Updated workers remain waiting until the user confirms.
                // First installations activate naturally, without skipWaiting.
            })
    );
});

// ─────────────────────────────────────────────
// ACTIVATE: Seleccionar la copia completa; limpieza después de confirmar el arranque
// ─────────────────────────────────────────────
self.addEventListener('activate', event => {
    // First installs and naturally activated workers also select their own
    // complete shell. An older cache must never win an offline global match.
    event.waitUntil((async () => {
        const state = await readSelectedShell();
        if (!state || state.owner !== CACHE_VERSION) {
            try {
                const response = await (await caches.open(CACHE_NAME)).match(new URL('./app-release.json', self.registration.scope).href);
                const release = response ? JSON.parse(await response.text()) : null;
                if (release?.version && await isCompleteShell(CACHE_NAME, release.version)) {
                    await writeSelectedShell({ owner: CACHE_VERSION, version: release.version, cacheName: CACHE_NAME, pins: [] });
                }
            } catch (_) { /* A legacy partial shell keeps the network fallback. */ }
        }
        await self.clients.claim();
    })());
});

// ─────────────────────────────────────────────
// FETCH: Estrategia por tipo de recurso
// ─────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    if (url.origin === self.location.origin && url.pathname.includes('/assets/voice-tinyasr/') && !/(?:\/worker|\/capture)\.js$/.test(url.pathname)) return;

    if (url.origin === self.location.origin && url.pathname.endsWith('/app-release.json') && url.searchParams.has('__incoming')) return;

    // 1) Ignorar requests que no sean GET
    if (event.request.method !== 'GET') return;

    // 2) Nunca interceptar llamadas a Firebase (son datos dinámicos)
    if (FIREBASE_HOSTS.some((host) => url.hostname.includes(host))) return;

    // 3) Nunca interceptar chrome-extension, blob, etc.
    if (!url.protocol.startsWith('http')) return;

    // Las URLs versionadas del SDK son estáticas. Conserva la versión exacta
    // para que Firebase Auth pueda leer la sesión local al arrancar sin red.
    const isFirebaseSdk = url.origin === 'https://www.gstatic.com'
        && /^\/firebasejs\/\d+\.\d+\.\d+\/firebase-[a-z-]+\.js$/.test(url.pathname);
    // 4) CDN externos → Cache First (rara vez cambian)
    if (isFirebaseSdk || CDN_HOSTS.some((host) => url.hostname.includes(host))) {
        event.respondWith(cacheFirst(event.request));
        return;
    }

    // 5) Navegación → copia verificada; red con límite si aún no hay una.
    //    La nueva versión se selecciona al confirmar la actualización.
    if (event.request.mode === 'navigate') {
        event.respondWith(networkFirst(event.request, event));
        return;
    }

    // 6) Recursos propios → misma copia verificada; red con límite como fallback.
    //    JavaScript y CSS deben pertenecer al mismo build: mezclar estructura
    //    nueva con estilos viejos rompe la interfaz aunque el código cargue.
    if (url.origin === self.location.origin &&
        (url.pathname.endsWith('.js') || url.pathname.endsWith('.css'))) {
        event.respondWith(networkFirstAsset(event.request, event));
        return;
    }

    // 7) Resto de assets propios (imágenes, fuentes) → Stale While Revalidate
    //    Sirve rápido desde cache, pero actualiza en background.
    event.respondWith(staleWhileRevalidate(event.request));
});

// ─────────────────────────────────────────────
// ESTRATEGIAS DE CACHE
// ─────────────────────────────────────────────

/**
 * Cache First: Sirve desde cache. Si no está, va a red y cachea.
 * Ideal para CDNs y assets que rara vez cambian.
 */
async function cacheFirst(request) {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
        const response = await fetch(request);
        if (response.ok) {
            await caches.open(CACHE_NAME)
                .then(cache => cache.put(request, response.clone()))
                .catch(() => { /* El módulo también puede cargarse si la caché está llena. */ });
        }
        return response;
    } catch (error) {
        // Sin red y sin cache → respuesta genérica de error
        return new Response('Recurso no disponible offline', {
            status: 503,
            statusText: 'Service Unavailable'
        });
    }
}

/**
 * Lanza la petición de red y guarda la respuesta en caché. La promesa queda
 * registrada en event.waitUntil para que el SW no se detenga a mitad de la
 * actualización cuando la respuesta ya se sirvió desde el caché.
 */
function fetchAndCache(request, event, init) {
    const slowTimer = setTimeout(markNetworkDegraded, SLOW_RESPONSE_MS);
    let cachePut = Promise.resolve();
    const network = fetch(request, init).then((response) => {
        clearTimeout(slowTimer);
        if (response.ok) {
            const copy = response.clone();
            cachePut = caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
    }, (error) => {
        clearTimeout(slowTimer);
        throw error;
    });
    if (event && typeof event.waitUntil === 'function') {
        event.waitUntil(network.then(() => cachePut).catch(() => {}));
    }
    return network;
}

function markNetworkDegraded() {
    networkDegradedUntil = Date.now() + DEGRADED_WINDOW_MS;
}

/**
 * Red primero con límite de espera. Sin copia en caché siempre espera a la red
 * (mejor lento que un 503). Con copia: la red gana si responde a tiempo; si
 * tarda más de NETWORK_TIMEOUT_MS o falla, se sirve la copia y el SW entra en
 * modo degradado, donde las siguientes peticiones salen del caché al instante.
 */
async function networkFirstWithDeadline(request, event, init) {
    const selected = await getSelectedShellResponse(request, event);
    if (selected) return selected;
    const fresh = await getFreshShellResponse(request, caches, CACHE_NAME);
    if (fresh) return fresh;
    const cached = await (await caches.open(CACHE_NAME)).match(request) || await caches.match(request);

    if (cached && Date.now() < networkDegradedUntil) {
        fetchAndCache(request, event, init).catch(() => {});
        return cached;
    }

    const network = fetchAndCache(request, event, init);
    if (!cached) return network;

    let timer;
    const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS);
    });
    try {
        const response = await Promise.race([network, deadline]);
        if (response) return response;
    } catch (error) {
        // Sin red: cae a la copia de abajo.
    } finally {
        clearTimeout(timer);
    }
    markNetworkDegraded();
    return cached;
}

/**
 * Network First: Intenta red primero. Si falla o tarda demasiado, sirve desde cache.
 * Ideal para navegación HTML (siempre obtener la más reciente).
 */
// A navigation request uses redirect:manual. Chromium rejects a followed
// redirect returned by respondWith(), even when its final status is 200.
// Cloudflare Pages canonicalizes index.html to the directory URL. Preserve
// the installed legacy entry (and its query) while serving the same shell.
function safeShellNavigationResponse(request, response) {
    if (!response?.redirected) return response;
    const root = new URL('./', self.registration.scope);
    const index = new URL('index.html', root);
    const source = new URL(request.url);
    const target = new URL(response.url);
    const isEntry = url => url.origin === root.origin
        && (url.pathname === root.pathname || url.pathname === index.pathname);
    if (!isEntry(source) || !isEntry(target) || !response.ok
        || !/text\/html/i.test(response.headers.get('Content-Type') || '')) return response;
    // Only reconstruct a verified same-scope HTML response. Its body and
    // headers are retained; the synthetic response has no redirect history.
    return new Response(response.body, {
        status: response.status, statusText: response.statusText, headers: response.headers
    });
}

async function networkFirst(request, event) {
    try {
        return safeShellNavigationResponse(request, await networkFirstWithDeadline(request, event));
    } catch (error) {
        // Prefer the selected version even for uncached query-string launches.
        const root = new URL('./', self.registration.scope).href;
        const entry = new Request(root);
        const fallback = await getSelectedShellResponse(entry, null)
            || await (await caches.open(CACHE_NAME)).match(root)
            || await caches.match('./index.html');
        if (fallback) return safeShellNavigationResponse(request, fallback);

        return new Response('App no disponible offline', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/html' }
        });
    }
}

/**
 * Network First para assets versionados entre sí (módulos JS y estilos CSS).
 * No usa index.html como fallback: responder HTML a un import produciría otro
 * SyntaxError y ocultaría el verdadero problema de conectividad.
 */
async function networkFirstAsset(request, event) {
    try {
        return await networkFirstWithDeadline(request, event, { cache: 'no-cache' });
    } catch (error) {
        return new Response('Recurso no disponible offline', {
            status: 503,
            statusText: 'Service Unavailable'
        });
    }
}

/**
 * Stale While Revalidate: Sirve desde cache inmediatamente,
 * y en background actualiza el cache con la versión de red.
 * Ideal para imágenes y fuentes propias — velocidad + frescura.
 */
async function staleWhileRevalidate(request) {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request) || await caches.match(request);

    // Lanzar fetch en background para actualizar
    const fetchPromise = fetch(request)
        .then((response) => {
            if (response.ok) {
                cache.put(request, response.clone());
            }
            return response;
        })
        .catch(() => new Response('Recurso no disponible offline', {
            status: 503,
            statusText: 'Service Unavailable'
        }));

    // Si hay cache, devolver inmediatamente. Si no, esperar la red.
    return cached || fetchPromise;
}

// ─────────────────────────────────────────────
// MENSAJES: Comunicación con la app
// ─────────────────────────────────────────────
// Explicit local reset is intentionally unavailable with a legacy/nonmatching
// worker or another visible/uncontrolled same-origin page. Only the requesting
// window's presence and total count are used; no page URLs/identifiers returned.
async function checkLocalResetClients(data,sourceId){
    if(data?.protocol!==1||!sourceId||typeof data.version!=='string')return {ok:false,reason:'worker-version'};
    const state=await readSelectedShell();
    if(!state||state.owner!==CACHE_VERSION||state.version!==data.version||state.pins?.some(pin=>pin.id===sourceId))
        return {ok:false,reason:'worker-version'};
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const ownOrigin=clients.filter(client=>new URL(client.url).origin===self.location.origin);
    if(!ownOrigin.some(client=>client.id===sourceId))return {ok:false,reason:'worker-version'};
    if(ownOrigin.length!==1)return {ok:false,reason:'other-clients'};
    return {ok:true,protocol:1,version:state.version,clientCount:1};
}

self.addEventListener('message', (event) => {
    const data = event.data, port = event.ports?.[0];
    if(data?.type==='CHECK_LOCAL_RESET_CLIENTS'&&port){
        event.waitUntil(checkLocalResetClients(data,event.source?.id).then(result=>port.postMessage(result))
            .catch(()=>port.postMessage({ok:false,reason:'worker-version'})));
        return;
    }
    if (data?.type === 'CANCEL_APP_PREPARATION') { preparations.get(data.token)?.abort(); return; }
    if (data?.type === 'PREPARE_APP_UPDATE' && port) {
        const controller = new AbortController(); preparations.set(data.token, controller);
        event.waitUntil(prepareApplicationShell(data, port, controller.signal)
            .then(result => port.postMessage(result)).catch(error => port.postMessage({ ok: false, message: error.message }))
            .finally(() => { if (preparations.get(data.token) === controller) preparations.delete(data.token); }));
        return;
    }
    if (data?.type === 'ACTIVATE_APP_UPDATE' && port) {
        event.waitUntil(activateApplicationShell(data).then(async result => {
            port.postMessage(result); await self.skipWaiting();
        }).catch(error => port.postMessage({ ok: false, message: error.message })));
        return;
    }
    if (data?.type === 'CONFIRM_APP_UPDATE' && port) {
        event.waitUntil(confirmApplicationShell(data.version, event.source?.id).then(result => port.postMessage(result))
            .catch(error => port.postMessage({ ok: false, message: error.message })));
        return;
    }

    if (event.data?.type === 'REFRESH_APP_SHELL' && event.ports[0]) {
        const port = event.ports[0];
        event.waitUntil(refreshAppShell({
            assets: PRECACHE_URLS, scope: self.registration.scope, cacheName: CACHE_NAME, storage: caches, fetcher: fetch
        }).then(updated => port.postMessage({ ok: true, updated })).catch(error => {
            console.error('[SW] No se pudo renovar la aplicación', error);
            port.postMessage({ ok: false });
        }));
    }

    if (event.data === 'SKIP_WAITING') {
        self.skipWaiting();
    }

    if (event.data === 'GET_VERSION') {
        event.waitUntil(readSelectedShell().then(state => event.ports[0].postMessage({ version: CACHE_VERSION,
            cacheName: state?.owner === CACHE_VERSION ? state.cacheName : CACHE_NAME })));
    }

    if (event.data === 'CLEAR_CACHE' && port) {
        port.postMessage({ ok: false, message: 'Usa Reparar interfaz para renovar solo los archivos de la aplicación.' });
    }
});