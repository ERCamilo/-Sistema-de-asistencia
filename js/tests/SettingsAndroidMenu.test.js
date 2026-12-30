import { SettingsTab, initSettingsUI, _resetSettingsNavState, commitAutoSaveOption } from '../modules/ui/SettingsUI.js';
import {
    GENERAL_SECTION_GROUPS,
    DATA_SECTION_GROUPS,
    TESTS_SECTION_GROUPS,
    buildGeneralSubtitles,
    buildDataSubtitles,
    buildTestsSubtitles,
    normalizeSearchText,
    searchSettings
} from '../modules/ui/settings/SettingsNavigationModel.js';
import { state, stateManager } from '../modules/core/AppState.js';
import { DOMDiff } from '../modules/utils/DOMDiff.js';
import {
    captureSettingsDraft,
    restoreSettingsDraft,
    discardSettingsDraft,
    refreshSettingsDraftBar
} from '../modules/ui/settings/SettingsDraftBar.js';
import { clearSettingsFormErrors, showSettingsFieldError } from '../modules/ui/settings/SettingsFormFeedback.js';
import { DEV_MODE_KEY } from '../modules/ui/settings/DeveloperMode.js';
import { APP_CONFIG } from '../modules/config/Config.js';

jest.mock('../modules/services/PersistenceService.js', () => ({ saveApplicationData: jest.fn() }));

const BASE_SETTINGS = {
    companyName: 'Constructora Horizonte',
    regularHoursPerDay: 8,
    overtimeFactor: 1.5,
    holidayFactor: 2,
    restDayFactor: 1.5,
    defaultDeductionPercentage: 2,
    holidays: [],
    payPeriod: {},
    iconSet: 'unicode',
    weatherEnabled: false,
    legacyNavigation: false,
    attendancePositionWatermarks: true,
    attendanceWatermarkContent: 'position',
    showAttendanceCardDeficit: false,
    attendanceDeficitUnit: 'days',
    loansCapacityStyle: 'gauge',
    loansKpiDensity: 'full',
    helpMode: 'always',
    miniConnectedReviewMode: 'daily',
    backupFrequency: 'daily',
    mirrorCadence: '5m'
};

function setupSettings(tab = 'general', { currentUser = null, settingOverrides = {}, snapshots = [] } = {}) {
    stateManager.batchSetState(raw => {
        raw.activeTab = 'settings';
        raw.settingsActiveTab = tab;
        raw.snapshots = snapshots;
        Object.assign(raw.settings, BASE_SETTINGS, settingOverrides);
    });
    initSettingsUI({
        state,
        icons: { get: () => '', getAvailableSets: () => ['unicode', 'lucide'] },
        holidayService: { renderSettingsCalendar: () => '<div id="mock-calendar">Calendario</div>' },
        get currentUser() { return currentUser; },
        get autoSyncEnabled() { return true; },
        calculateStorageStats: () => ({ percentage: 10, usedMB: 0.5, available: '4.5MB' })
    });
    document.body.innerHTML = SettingsTab();
    refreshSettingsDraftBar(document);
}

beforeEach(() => {
    localStorage.removeItem(DEV_MODE_KEY);
    _resetSettingsNavState();
});

afterEach(() => {
    localStorage.removeItem(DEV_MODE_KEY);
    clearSettingsFormErrors(document);
    discardSettingsDraft({ doc: document });
    _resetSettingsNavState();
    document.body.innerHTML = '';
    delete window.changeSettingsTab;
    delete window.showConfirm;
    delete window.openVoiceSettings;
    jest.clearAllMocks();
});

describe('SettingsNavigationModel — modelo puro y buscador', () => {
    test('normaliza tildes y mayúsculas en la búsqueda', () => {
        expect(normalizeSearchText('Nómina y Deducción')).toBe('nomina y deduccion');
        const hits = searchSettings('nomina');
        expect(hits.length).toBeGreaterThan(0);
        expect(hits.some(item => item.tab === 'calendar')).toBe(true);
    });

    test.each([
        ['encargados', 'general', 'company', 'settings-mini-operators-btn'],
        ['supabase', 'general', 'connections', 'settings-supabase-btn'],
        ['recibir asistencia', 'general', 'connections', 'settings-confirmed-days-btn']
    ])('conserva el acceso a %s desde la búsqueda', (query, tab, section, focusId) => {
        expect(searchSettings(query)).toContainEqual(expect.objectContaining({ tab, section, focusId }));
    });

    test('respeta modo desarrollador y sesión al buscar ajustes', () => {
        expect(searchSettings('camara', { developerMode: false })).toEqual([]);
        expect(searchSettings('camara', { developerMode: true }).some(i => i.tab === 'tests')).toBe(true);

        expect(searchSettings('snapshots', { signedIn: false })).toEqual([]);
        expect(searchSettings('snapshots', { signedIn: true }).some(i => i.section === 'snapshots')).toBe(true);
    });

    test('subtítulos dinámicos reflejan estado actual en General y Datos', () => {
        const gen = buildGeneralSubtitles({
            settings: { ...BASE_SETTINGS, weatherEnabled: true, loansCapacityStyle: 'stacked', loansKpiDensity: 'compact' }
        });
        expect(gen.company).toContain('Constructora Horizonte');
        expect(gen.appearance).toContain('Clima activo');
        expect(gen.loans).toContain('Barra multicapa');
        expect(gen.loans).toContain('Vista minimalista');
        expect(gen.maintenance).toContain('Ayuda:');
        expect(gen.about).toBeUndefined();

        const dataSignedIn = buildDataSubtitles({
            useIndexedDB: true,
            snapshots: [{ id: '1' }, { id: '2' }],
            settings: { backupFrequency: 'weekly', mirrorCadence: '1m' }
        }, { uid: 'u1' });
        expect(dataSignedIn.cloud).toContain('Semanales');
        expect(dataSignedIn.cloud).toContain('1 min');
        expect(dataSignedIn.snapshots).toContain('2 versiones');
        expect(dataSignedIn.storage).toContain('IndexedDB');
    });
});

describe('Ajustes estilo Android — Hub y subpantallas en General', () => {
    test('renderiza el hub agrupado con subtítulos dinámicos, entrada a Voz y paneles ocultos en el DOM', () => {
        setupSettings('general');

        const hub = document.querySelector('[data-settings-hub="general"]');
        expect(hub.hidden).toBe(false);

        const sections = [...hub.querySelectorAll('.stg-m3-section-title')].map(el => el.textContent.trim());
        expect(sections).toEqual(GENERAL_SECTION_GROUPS.map(g => g.title));

        const rows = [...hub.querySelectorAll('[data-settings-action="open-settings-section"]')].map(el => el.dataset.value);
        expect(rows).toEqual(['company', 'connections', 'appearance', 'attendance', 'loans', 'maintenance', 'app']);

        expect(hub.querySelector('[data-settings-action="open-voice-settings"]')).not.toBeNull();
        expect(hub.textContent).toContain('Constructora Horizonte');

        for (const id of rows) {
            const panel = document.querySelector(`[data-settings-panel="${id}"]`);
            expect(panel).not.toBeNull();
            expect(panel.hidden).toBe(true);
            expect(panel.hasAttribute('data-history-layer')).toBe(false);
        }
    });

    test('abrir una categoría muestra su subpantalla con capa AppHistory y ← vuelve al hub conservando borradores y actualizando subtítulos', () => {
        setupSettings('general');

        document.querySelector('[data-settings-hub="general"] [data-value="company"]').click();
        const hub = document.querySelector('[data-settings-hub="general"]');
        const companyPanel = document.querySelector('[data-settings-panel="company"]');
        expect(hub.hidden).toBe(true);
        expect(companyPanel.hidden).toBe(false);
        expect(companyPanel.getAttribute('data-history-layer')).toBe('on');

        const nameInput = document.getElementById('companyName');
        nameInput.value = 'Obra Editada';
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));

        companyPanel.querySelector('[data-settings-action="settings-back"]').click();
        expect(hub.hidden).toBe(false);
        expect(companyPanel.hidden).toBe(true);
        expect(companyPanel.hasAttribute('data-history-layer')).toBe(false);
        expect(document.getElementById('companyName').value).toBe('Obra Editada');
        expect(document.getElementById('settings-draft-bar').hidden).toBe(false);

        document.querySelector('[data-settings-hub="general"] [data-value="appearance"]').click();
        const weather = document.getElementById('weatherEnabled');
        weather.checked = true;
        weather.dispatchEvent(new Event('change', { bubbles: true }));
        document.querySelector('[data-settings-panel="appearance"] [data-settings-action="settings-back"]').click();

        const appearanceSub = document.querySelector('[data-settings-hub="general"] [data-value="appearance"] .stg-m3-copy small').textContent;
        expect(appearanceSub).toContain('Clima activo');
        expect(document.getElementById('companyName').value).toBe('Obra Editada');
    });

    test('un re-render reactivo vía DOMDiff conserva la subpantalla abierta; cambiar de pestaña vuelve al hub', () => {
        setupSettings('general');
        document.querySelector('[data-settings-hub="general"] [data-value="attendance"]').click();

        const screen = document.getElementById('settings-screen');
        const snap = captureSettingsDraft(document);
        DOMDiff.patchSelf(screen, SettingsTab());
        restoreSettingsDraft(snap, document);

        expect(document.querySelector('[data-settings-panel="attendance"]').hidden).toBe(false);
        expect(document.querySelector('[data-settings-hub="general"]').hidden).toBe(true);

        stateManager.batchSetState(raw => { raw.settingsActiveTab = 'data'; });
        DOMDiff.patchSelf(document.getElementById('settings-screen'), SettingsTab());
        expect(document.querySelector('[data-settings-hub="data"]').hidden).toBe(false);
    });

    test('error de validación en un campo oculto abre automáticamente su subpantalla antes de enfocarlo', () => {
        setupSettings('general');
        expect(document.querySelector('[data-settings-panel="company"]').hidden).toBe(true);

        showSettingsFieldError('companyName', 'Escribe el nombre de la empresa', document);

        expect(document.querySelector('[data-settings-panel="company"]').hidden).toBe(false);
        expect(document.querySelector('[data-settings-hub="general"]').hidden).toBe(true);
        expect(document.activeElement).toBe(document.getElementById('companyName'));
        expect(document.getElementById('settings-error-companyName').textContent).toContain('Escribe el nombre');
    });
});

describe('Ajustes estilo Android — Buscador y navegación entre pestañas', () => {
    test('buscar "clima", "feriado", "respaldo" y "voz" filtra y salta al ajuste correspondiente', () => {
        setupSettings('general');
        const input = document.getElementById('settingsSearchInput');

        input.value = 'clima';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const resultsHost = document.querySelector('[data-settings-search-results]');
        expect(resultsHost.hidden).toBe(false);
        expect(document.querySelector('[data-settings-tab-body]').hidden).toBe(true);

        const climateResult = [...resultsHost.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.section === 'appearance');
        expect(climateResult).toBeTruthy();
        climateResult.click();

        expect(resultsHost.hidden).toBe(true);
        expect(document.querySelector('[data-settings-panel="appearance"]').hidden).toBe(false);
        expect(document.activeElement).toBe(document.getElementById('weatherEnabled'));

        input.value = 'voz';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        window.openVoiceSettings = jest.fn();
        document.querySelector('[data-settings-action="jump-settings-result"][data-target-action="open-voice-settings"]').click();
        expect(window.openVoiceSettings).toHaveBeenCalledTimes(1);

        input.value = 'respaldo';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const storageHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.tab === 'data' && btn.dataset.section === 'storage');
        expect(storageHit).toBeTruthy();

        window.changeSettingsTab = (tab) => {
            stateManager.batchSetState(raw => { raw.settingsActiveTab = tab; });
            DOMDiff.patchSelf(document.getElementById('settings-screen'), SettingsTab());
        };
        storageHit.click();
        expect(document.querySelector('[data-settings-panel="storage"]').hidden).toBe(false);

        input.value = 'feriado';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const holidayHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.tab === 'calendar');
        expect(holidayHit).toBeTruthy();
        holidayHit.click();
        expect(document.getElementById('mock-calendar')).not.toBeNull();
    });

    test('saltar desde el buscador a otra pestaña con borrador pendiente pide confirmación antes de descartar', () => {
        setupSettings('general');
        const company = document.getElementById('companyName');
        company.value = 'Borrador sin guardar';
        company.dispatchEvent(new Event('input', { bubbles: true }));

        const search = document.getElementById('settingsSearchInput');
        search.value = 'feriado';
        search.dispatchEvent(new Event('input', { bubbles: true }));

        window.changeSettingsTab = jest.fn();
        window.showConfirm = jest.fn();

        const holidayHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.tab === 'calendar');
        holidayHit.click();

        expect(window.showConfirm).toHaveBeenCalledTimes(1);
        expect(window.changeSettingsTab).not.toHaveBeenCalled();

        window.showConfirm.mock.calls[0][0].onConfirm();
        expect(window.changeSettingsTab).toHaveBeenCalledWith('calendar');
    });
});

describe('Ajustes estilo Android — Datos (sesión vs invitado)', () => {
    test('sin sesión muestra tarjeta de acceso y solo categorías locales; oculta Estado del dispositivo al abrir subpantalla', () => {
        setupSettings('data', { currentUser: null });
        const hub = document.querySelector('[data-settings-hub="data"]');
        const rows = [...hub.querySelectorAll('[data-settings-action="open-settings-section"]')].map(el => el.dataset.value);
        expect(rows).toEqual(['storage', 'health', 'danger']);
        expect(document.getElementById('settings-device-status').hidden).toBe(false);
        expect(document.getElementById('settings-device-status').open).toBe(false);

        hub.querySelector('[data-value="storage"]').click();
        expect(document.querySelector('[data-settings-panel="storage"]').hidden).toBe(false);
        expect(document.getElementById('settings-device-status').hidden).toBe(true);
    });

    test('con sesión muestra todas las categorías de Datos (nube, copias, almacenamiento, salud y avanzado)', () => {
        setupSettings('data', {
            currentUser: { uid: 'u1', displayName: 'Erlin Camilo', email: 'erlin@example.invalid' },
            snapshots: [{ id: 'snap-1', type: 'manual', createdAt: Date.now(), employeeCount: 4, attendanceCount: 12 }]
        });
        const hub = document.querySelector('[data-settings-hub="data"]');
        const rows = [...hub.querySelectorAll('[data-settings-action="open-settings-section"]')].map(el => el.dataset.value);
        const expected = DATA_SECTION_GROUPS.flatMap(g => g.items.map(i => i.id));
        expect(rows).toEqual(expected);

        hub.querySelector('[data-value="snapshots"]').click();
        expect(document.querySelector('[data-settings-panel="snapshots"]').hidden).toBe(false);
        expect(document.querySelector('[data-settings-panel="snapshots"]').textContent).toContain('Versiones de respaldo');
    });
});

describe('Ajustes estilo Android — Temas visuales (Material 3, Alto contraste y Claro futuro) y Ripple', () => {
    test('commitAutoSaveOption valida settingsVisualTheme y rechaza valores futuros o desconocidos', () => {
        const fakeState = { settings: {} };
        const fakeSave = jest.fn();
        const batch = jest.fn(cb => cb());

        expect(commitAutoSaveOption({
            name: 'settingsVisualTheme',
            value: 'high-contrast',
            deps: { state: fakeState, batchSetState: batch, save: fakeSave, now: () => 1234 }
        })).toEqual({ committed: true, key: 'settingsVisualTheme' });
        expect(fakeState.settings.settingsVisualTheme).toBe('high-contrast');

        expect(commitAutoSaveOption({
            name: 'settingsVisualTheme',
            value: 'm3-dark',
            deps: { state: fakeState, batchSetState: batch, save: fakeSave, now: () => 1235 }
        })).toEqual({ committed: true, key: 'settingsVisualTheme' });
        expect(fakeState.settings.settingsVisualTheme).toBe('m3-dark');

        expect(commitAutoSaveOption({
            name: 'settingsVisualTheme',
            value: 'm3-light',
            deps: { state: fakeState, batchSetState: batch, save: fakeSave, now: () => 1236 }
        })).toEqual({ committed: false });
        expect(commitAutoSaveOption({
            name: 'settingsVisualTheme',
            value: 'neon-invalid',
            deps: { state: fakeState, batchSetState: batch, save: fakeSave, now: () => 1237 }
        })).toEqual({ committed: false });
    });

    test('elegir Alto contraste actualiza el tema en vivo, persiste en state y actualiza subtítulo al volver', () => {
        setupSettings('general');
        const screen = document.getElementById('settings-screen');
        expect(screen.dataset.settingsTheme).toBe('m3-dark');

        document.querySelector('[data-settings-hub="general"] [data-value="appearance"]').click();
        const hcRadio = document.getElementById('settingsVisualTheme-hc');
        expect(hcRadio).not.toBeNull();

        hcRadio.checked = true;
        hcRadio.dispatchEvent(new Event('change', { bubbles: true }));

        expect(screen.dataset.settingsTheme).toBe('high-contrast');
        expect(state.settings.settingsVisualTheme).toBe('high-contrast');

        document.querySelector('[data-settings-panel="appearance"] [data-settings-action="settings-back"]').click();
        const appearanceSub = document.querySelector('[data-settings-hub="general"] [data-value="appearance"] .m3-sub, [data-settings-hub="general"] [data-value="appearance"] small');
        expect(appearanceSub.textContent).toContain('Alto contraste');
    });

    test('buscar "alto contraste" y "claro" salta a Apariencia; pointerdown genera onda ripple sin errores', () => {
        setupSettings('general');
        const input = document.getElementById('settingsSearchInput');

        input.value = 'alto contraste';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        let themeHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.focusId === 'settingsVisualTheme-dark');
        expect(themeHit).toBeTruthy();

        input.value = 'claro';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        themeHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.focusId === 'settingsVisualTheme-dark');
        expect(themeHit).toBeTruthy();
        themeHit.click();

        expect(document.querySelector('[data-settings-panel="appearance"]').hidden).toBe(false);

        const backBtn = document.querySelector('[data-settings-panel="appearance"] [data-settings-action="settings-back"]');
        backBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(backBtn.querySelector('.stg-ripple-wave')).not.toBeNull();
    });
});

describe('Ajustes estilo Android — Pruebas (modo desarrollador)', () => {
    test('renderiza el hub agrupado de Pruebas con sus 5 subpantallas y banner desarrollador', () => {
        localStorage.setItem(DEV_MODE_KEY, '1');
        setupSettings('tests');

        const hub = document.querySelector('[data-settings-hub="tests"]');
        expect(hub).not.toBeNull();
        expect(hub.hidden).toBe(false);
        expect(hub.querySelector('[data-developer-mode]')).not.toBeNull();
        expect(document.getElementById('settings-experiments-title').textContent).toBe('Funciones en prueba');

        const rows = [...hub.querySelectorAll('[data-settings-action="open-settings-section"]')].map(el => el.dataset.value);
        const expected = TESTS_SECTION_GROUPS.flatMap(g => g.items.map(i => i.id));
        expect(rows).toEqual(expected);

        for (const id of expected) {
            const panel = document.querySelector(`[data-settings-panel="${id}"]`);
            expect(panel).not.toBeNull();
            expect(panel.hidden).toBe(true);
        }

        const subs = buildTestsSubtitles({ settings: { newBottomNav: true, receiptCamera21: true, receiptAutoCrop: true } });
        expect(subs.navigation).toContain('Activa');
        expect(subs.camera).toContain('Cámara 2.1');
        expect(subs.camera).toContain('Recorte: Sí');
    });

    test('abrir una categoría en Pruebas activa AppHistory, conserva experimentos fuera de details y ← actualiza subtítulos', () => {
        localStorage.setItem(DEV_MODE_KEY, '1');
        setupSettings('tests');

        const hub = document.querySelector('[data-settings-hub="tests"]');
        hub.querySelector('[data-value="camera"]').click();

        const cameraPanel = document.querySelector('[data-settings-panel="camera"]');
        expect(hub.hidden).toBe(true);
        expect(cameraPanel.hidden).toBe(false);
        expect(cameraPanel.getAttribute('data-history-layer')).toBe('on');
        expect(document.getElementById('receiptAutoCrop').closest('details')).toBeNull();

        stateManager.batchSetState(raw => { raw.settings.receiptAutoCrop = true; });
        cameraPanel.querySelector('[data-settings-action="settings-back"]').click();

        expect(hub.hidden).toBe(false);
        expect(cameraPanel.hidden).toBe(true);
        expect(hub.querySelector('[data-value="camera"] small').textContent).toContain('Recorte: Sí');
    });

    test('buscar "camara" y "splitx" en modo desarrollador abre la subpantalla correspondiente en Pruebas', () => {
        localStorage.setItem(DEV_MODE_KEY, '1');
        setupSettings('general');

        window.changeSettingsTab = jest.fn((nextTab) => {
            stateManager.batchSetState(raw => { raw.settingsActiveTab = nextTab; });
            document.body.innerHTML = SettingsTab();
        });

        const input = document.getElementById('settingsSearchInput');
        input.value = 'camara';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const camHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.tab === 'tests' && btn.dataset.section === 'camera');
        expect(camHit).toBeTruthy();
        camHit.click();

        expect(document.querySelector('[data-settings-panel="camera"]').hidden).toBe(false);
        expect(document.getElementById('settings-screen').dataset.settingsDraftTab).toBe('tests');

        const input2 = document.getElementById('settingsSearchInput');
        input2.value = 'splitx';
        input2.dispatchEvent(new Event('input', { bubbles: true }));
        const splitxHit = [...document.querySelectorAll('[data-settings-action="jump-settings-result"]')]
            .find(btn => btn.dataset.tab === 'tests' && btn.dataset.section === 'devtools');
        expect(splitxHit).toBeTruthy();
        splitxHit.click();

        expect(document.querySelector('[data-settings-panel="devtools"]').hidden).toBe(false);
    });
});

describe('Ajustes estilo Android — Submenú Aplicación y actualizaciones', () => {
    test('muestra el acceso en el hub de General y abre el submenú con versión, instalación, actualización y reparación', () => {
        setupSettings('general');

        const appRow = document.querySelector('[data-settings-hub="general"] [data-value="app"]');
        expect(appRow).not.toBeNull();
        expect(appRow.textContent).toContain('Aplicación y actualizaciones');

        const appPanel = document.querySelector('[data-settings-panel="app"]');
        expect(appPanel).not.toBeNull();
        expect(appPanel.hidden).toBe(true);

        appRow.click();
        expect(appPanel.hidden).toBe(false);

        const card = appPanel.querySelector('#settings-app-card[data-settings-app-card]');
        expect(card).not.toBeNull();
        expect(card.textContent).toContain(`Versión ${APP_CONFIG.VERSION}`);
        expect(card.querySelector('#settings-version-tap-btn')).not.toBeNull();
        expect(card.querySelector('#install-pwa-button')).not.toBeNull();
        expect(card.querySelector('#settings-check-updates-btn')).not.toBeNull();
        expect(card.querySelector('#settings-repair-app-btn')).not.toBeNull();
        expect(card.querySelector('#settings-whats-new-btn')).not.toBeNull();
        expect(card.querySelector('#install-pwa-status')).not.toBeNull();
        expect(card.querySelector('#app-update-status')).not.toBeNull();
        expect(card.querySelector('#settings-install-manual')).not.toBeNull();

        appPanel.querySelector('[data-settings-action="settings-back"]').click();
        expect(appPanel.hidden).toBe(true);
    });

    test('tocar 7 veces la versión en Aplicación y actualizaciones abre Pruebas y volver a tocar 7 veces la oculta', () => {
        const notify = jest.fn();
        window.showNotification = notify;
        window.changeSettingsTab = jest.fn((nextTab) => {
            stateManager.batchSetState(raw => { raw.settingsActiveTab = nextTab; });
            document.body.innerHTML = SettingsTab();
        });

        try {
            setupSettings('general');
            document.querySelector('[data-settings-hub="general"] [data-value="app"]').click();
            for (let i = 0; i < 7; i++) {
                document.getElementById('settings-version-tap-btn').click();
            }
            expect(localStorage.getItem(DEV_MODE_KEY)).toBe('1');
            expect(window.changeSettingsTab).toHaveBeenLastCalledWith('tests');
            expect(document.querySelector('[data-settings-hub="tests"]')).not.toBeNull();

            setupSettings('general');
            document.querySelector('[data-settings-hub="general"] [data-value="app"]').click();
            for (let i = 0; i < 7; i++) {
                document.getElementById('settings-version-tap-btn').click();
            }
            expect(localStorage.getItem(DEV_MODE_KEY)).toBeNull();
            document.body.innerHTML = SettingsTab();
            expect(document.querySelector('[data-settings-action="change-settings-tab"][data-value="tests"]')).toBeNull();
        } finally {
            delete window.showNotification;
        }
    });

    test('Instalar app delega a handleInstallPWA si existe y abre los pasos manuales como respaldo si no está', () => {
        setupSettings('general');
        document.querySelector('[data-settings-hub="general"] [data-value="app"]').click();
        const installBtn = document.getElementById('install-pwa-button');
        const manual = document.getElementById('settings-install-manual');
        expect(manual.open).toBe(false);

        installBtn.click();
        expect(manual.open).toBe(true);
        installBtn.click();
        expect(manual.open).toBe(false);

        window.handleInstallPWA = jest.fn();
        try {
            installBtn.click();
            expect(window.handleInstallPWA).toHaveBeenCalledTimes(1);
            expect(manual.open).toBe(false);
        } finally {
            delete window.handleInstallPWA;
        }
    });

    test('buscar instalar, actualizar, reparar o pruebas apunta al submenú app y Dirección de SA vive en Ayuda, Mini y soporte', () => {
        expect(searchSettings('instalar', { developerMode: false }).some(i => i.focusId === 'install-pwa-button' && i.section === 'app')).toBe(true);
        expect(searchSettings('actualizar', { developerMode: false }).some(i => i.focusId === 'settings-check-updates-btn' && i.section === 'app')).toBe(true);
        expect(searchSettings('reparar', { developerMode: false }).some(i => i.focusId === 'settings-repair-app-btn' && i.section === 'app')).toBe(true);
        expect(searchSettings('pruebas', { developerMode: false }).some(i => i.focusId === 'settings-check-updates-btn' && i.section === 'app')).toBe(true);

        setupSettings('general');
        document.querySelector('[data-settings-hub="general"] [data-value="maintenance"]').click();
        const maintenancePanel = document.querySelector('[data-settings-panel="maintenance"]');
        expect(maintenancePanel.hidden).toBe(false);
        expect(maintenancePanel.querySelector('[data-settings-current-address]')).not.toBeNull();
        expect(maintenancePanel.querySelector('[data-settings-current-origin]')).not.toBeNull();
        expect(maintenancePanel.querySelector('#settings-export-errors-btn')).not.toBeNull();
    });
});



describe('Ajustes estilo Android — escritorio (maestro-detalle)', () => {
    afterEach(() => { delete window.matchMedia; });

    test('en ≥1024 px el hub queda visible, abre la primera sección y marca la fila activa', () => {
        window.matchMedia = query => ({ matches: query.includes('min-width: 1024px'), addEventListener() {}, removeEventListener() {} });
        setupSettings('general');
        const hub = document.querySelector('[data-settings-hub="general"]');
        expect(hub.hidden).toBe(false);
        const visiblePanels = [...document.querySelectorAll('[data-settings-panel]')].filter(p => !p.hidden);
        expect(visiblePanels).toHaveLength(1);

        const rows = [...hub.querySelectorAll('[data-settings-action="open-settings-section"]')];
        const other = rows.find(r => r.dataset.value !== visiblePanels[0].dataset.settingsPanel);
        other.click();
        expect(hub.hidden).toBe(false);
        expect(document.querySelector(`[data-settings-panel="${other.dataset.value}"]`).hidden).toBe(false);
        expect(document.querySelector('[aria-current="true"]')?.dataset.value).toBe(other.dataset.value);
        expect(document.getElementById('settings-screen').dataset.settingsLayout).toBe('split');
    });
});
