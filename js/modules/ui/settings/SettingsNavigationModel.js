import { normalizeHelpMode } from '../../components/HelpController.js';

const ICON_PATHS = {
    building: '<path d="M4 20V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v14"/><path d="M15 10h3a2 2 0 0 1 2 2v8"/><path d="M2 20h20"/><path d="M8 8h3"/><path d="M8 12h3"/><path d="M8 16h3"/>',
    sliders: '<path d="M4 6h10"/><path d="M18 6h2"/><path d="M4 12h4"/><path d="M12 12h8"/><path d="M4 18h12"/><path d="M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1"/><path d="m9 13 2 2 4-4"/>',
    creditCard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/><path d="M6 15h4"/>',
    mic: '<rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v5"/><path d="M8 22h8"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    chevronRight: '<path d="m9 6 6 6-6 6"/>',
    arrowLeft: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    cloud: '<path d="M17.5 19H7a4.5 4.5 0 0 1-.4-8.98A5.5 5.5 0 0 1 17.3 9a3.5 3.5 0 0 1 .2 10z"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
    shield: '<path d="M12 3 4 7v5c0 5 3.4 8.7 8 10 4.6-1.3 8-5 8-10V7l-8-4z"/><path d="m9 12 2 2 4-4"/>',
    hardDrive: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 14h18"/><path d="M7 17h.01"/><path d="M11 17h.01"/>',
    alertTriangle: '<path d="m10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 10h18"/><path d="M8 2v4"/><path d="M16 2v4"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    flask: '<path d="M9 3h6"/><path d="M10 3v6l-5.2 8.7A2 2 0 0 0 6.5 21h11a2 2 0 0 0 1.7-3.3L14 9V3"/><path d="M7.5 15h9"/>',
    palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-5-4.5-8.6-10-8.6Z"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
    smartphone: '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>'
};

export function settingsIcon(name, { size = 20, className = '' } = {}) {
    const body = ICON_PATHS[name] || ICON_PATHS.settings;
    const cls = className ? ` class="${className}"` : '';
    return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export const GENERAL_SECTION_GROUPS = Object.freeze([
    {
        id: 'workspace',
        title: 'Espacio de trabajo',
        items: [
            {
                id: 'company',
                title: 'Empresa y proyecto',
                icon: 'building',
                tone: 'cyan',
                desc: 'Nombre de la empresa y obra de trabajo',
                hasVoiceEntryAfter: true
            },
            {
                id: 'connections',
                title: 'Conexiones',
                icon: 'cloud',
                tone: 'green',
                desc: 'Obra activa, Supabase, Mini y Revisiones'
            }
        ]
    },
    {
        id: 'personalization',
        title: 'Personalización',
        items: [
            {
                id: 'appearance',
                title: 'Apariencia e interfaz',
                icon: 'sliders',
                tone: 'sky',
                desc: 'Navegación, iconos, clima y mini-mapa'
            },
            {
                id: 'attendance',
                title: 'Asistencia y tarjetas',
                icon: 'clipboard',
                tone: 'green',
                desc: 'Marcas de agua y déficit en tarjetas'
            },
            {
                id: 'loans',
                title: 'Préstamos',
                icon: 'creditCard',
                tone: 'amber',
                desc: 'Medidor de capacidad y densidad de métricas'
            }
        ]
    },
    {
        id: 'system',
        title: 'Sistema y soporte',
        items: [
            {
                id: 'maintenance',
                title: 'Ayuda, Mini y soporte',
                icon: 'wrench',
                tone: 'slate',
                desc: 'Tooltips, revisión de Mini, log de errores y dirección de SA'
            },
            {
                id: 'app',
                title: 'Aplicación y actualizaciones',
                icon: 'smartphone',
                tone: 'cyan',
                desc: 'Versión, instalación, actualizaciones y reparación de interfaz'
            }
        ]
    }
]);

export const DATA_SECTION_GROUPS = Object.freeze([
    {
        id: 'sync',
        title: 'Respaldos y sincronización',
        guestTitle: 'Respaldos locales',
        items: [
            {
                id: 'cloud',
                requiresAuth: true,
                title: 'Sincronización en la nube',
                icon: 'cloud',
                tone: 'blue',
                desc: 'Sincronización manual, copias automáticas y frecuencia'
            },
            {
                id: 'snapshots',
                requiresAuth: true,
                title: 'Versiones de respaldo',
                icon: 'history',
                tone: 'cyan',
                desc: 'Restaurar o limpiar copias guardadas en la nube'
            },
            {
                id: 'storage',
                title: 'Almacenamiento y archivo local',
                icon: 'hardDrive',
                tone: 'green',
                desc: 'Espacio del dispositivo, motor local y respaldos .json'
            }
        ]
    },
    {
        id: 'health-advanced',
        title: 'Salud y avanzado',
        items: [
            {
                id: 'health',
                title: 'Salud y limpieza de datos',
                icon: 'shield',
                tone: 'amber',
                desc: 'Duplicados, conciliación de obras e historial huérfano'
            },
            {
                id: 'danger',
                title: 'Opciones avanzadas y borrado',
                icon: 'alertTriangle',
                tone: 'red',
                desc: 'Reemplazar datos o limpiar el dispositivo'
            }
        ]
    }
]);

export const TESTS_SECTION_GROUPS = Object.freeze([
    {
        id: 'experiments',
        title: 'Funciones en prueba',
        titleId: 'settings-experiments-title',
        items: [
            {
                id: 'navigation',
                title: 'Navegación y NFC',
                icon: 'sliders',
                tone: 'cyan',
                desc: 'Barra inferior de 5 posiciones y prueba de lectura NFC'
            },
            {
                id: 'camera',
                title: 'Cámara de facturas',
                icon: 'camera',
                tone: 'sky',
                desc: 'Cámara 2.0/2.1, recorte, enderezado y diagnóstico local'
            },
            {
                id: 'pettycash',
                title: 'Caja chica experimental',
                icon: 'creditCard',
                tone: 'green',
                desc: 'Pantalla nueva de Caja chica e indicador de seguridad'
            }
        ]
    },
    {
        id: 'tools',
        title: 'Diagnóstico y herramientas',
        items: [
            {
                id: 'diagnostics',
                title: 'Pruebas y diagnóstico',
                icon: 'shield',
                tone: 'amber',
                desc: 'Guía de inicio, suite automática y simulador de carga'
            },
            {
                id: 'devtools',
                title: 'Herramientas de desarrollo',
                icon: 'wrench',
                tone: 'slate',
                desc: 'Conexión SplitX y vistas previas seguras de modales y avisos'
            }
        ]
    }
]);

export const GENERAL_SECTION_BY_ID = new Map(
    GENERAL_SECTION_GROUPS.flatMap(group => group.items.map(item => [item.id, item]))
);

export const DATA_SECTION_BY_ID = new Map(
    DATA_SECTION_GROUPS.flatMap(group => group.items.map(item => [item.id, item]))
);

export const TESTS_SECTION_BY_ID = new Map(
    TESTS_SECTION_GROUPS.flatMap(group => group.items.map(item => [item.id, item]))
);

export function buildGeneralSubtitles(state = {}, appVersion = '') {
    const s = state.settings || {};
    const companyName = String(s.companyName || '').trim() || 'Sin nombre';
    const navLabel = s.legacyNavigation ? 'Menú superior' : 'Barra inferior';
    const iconLabel = s.iconSet || 'unicode';
    const weatherLabel = s.weatherEnabled === true ? 'activo' : 'apagado';
    const themePrefix = s.settingsVisualTheme === 'high-contrast' ? 'Alto contraste · ' : '';

    const watermarksOn = s.attendancePositionWatermarks !== false;
    const watermarkContent = s.attendanceWatermarkContent === 'number' ? 'Número' : 'Icono';
    const showDeficit = s.showAttendanceCardDeficit === true;
    const deficitUnit = s.attendanceDeficitUnit === 'hours' ? 'Horas' : 'Días';

    const loansStyle = s.loansCapacityStyle === 'stacked' ? 'Barra multicapa' : 'Medidor circular';
    const loansDensity = s.loansKpiDensity === 'compact' ? 'Vista minimalista' : 'Vista completa';

    const helpMode = normalizeHelpMode(s.helpMode);
    const helpLabel = helpMode === 'first-time' ? 'Una vez' : helpMode === 'off' ? 'Apagada' : 'Siempre';
    const miniLabel = s.miniConnectedReviewMode === 'compare' ? 'Comparar lista' : 'Revisión guiada';
    const versionPrefix = appVersion ? `v${appVersion} · ` : '';

    return {
        connections: 'Vincular obra · Actualizar datos · Recibir asistencia',
        company: `${companyName} · Configurar proyecto`,
        appearance: `${themePrefix}${navLabel} · Iconos ${iconLabel} · Clima ${weatherLabel}`,
        attendance: `Marca de agua: ${watermarksOn ? watermarkContent : 'Oculta'} · Déficit: ${showDeficit ? deficitUnit : 'Oculto'}`,
        loans: `${loansStyle} · ${loansDensity}`,
        maintenance: `Ayuda: ${helpLabel} · Mini: ${miniLabel}`,
        app: `${versionPrefix}Instalar, actualizar y reparar`
    };
}

export function buildDataSubtitles(state = {}, currentUser = null) {
    const s = state.settings || {};
    const backupMap = {
        none: 'Desactivadas',
        daily: 'Diarias',
        weekly: 'Semanales',
        monthly: 'Mensuales'
    };
    const cadenceMap = {
        instant: 'Instantáneo',
        '1m': '1 min',
        '5m': '5 min',
        '15m': '15 min',
        manual: 'Manual'
    };
    const backupLabel = backupMap[s.backupFrequency] || 'Desactivadas';
    const cadenceLabel = cadenceMap[s.mirrorCadence || '5m'] || '5 min';
    const snapshotCount = Array.isArray(state.snapshots) ? state.snapshots.length : 0;

    return {
        cloud: `Copias: ${backupLabel} · Frecuencia: ${cadenceLabel}`,
        snapshots: state.isLoadingSnapshots
            ? 'Cargando copias…'
            : `${snapshotCount} ${snapshotCount === 1 ? 'versión' : 'versiones'} en la nube`,
        storage: `${state.useIndexedDB ? 'IndexedDB' : 'LocalStorage'} · Exportar e importar .json`,
        health: 'Duplicados, obras e historial huérfano',
        danger: currentUser ? 'Reemplazar nube o borrar datos' : 'Borrado local total'
    };
}

export function buildTestsSubtitles(state = {}) {
    const s = state.settings || {};
    const camOn = s.newReceiptCamera !== false;
    const camLabel = camOn ? (s.receiptCamera21 === true ? 'Cámara 2.1' : 'Cámara 2.0') : 'Cámara nativa';

    return {
        navigation: `Barra nueva: ${s.newBottomNav === true ? 'Activa' : 'Apagada'} · Lectura NFC`,
        camera: `${camLabel} · Recorte: ${s.receiptAutoCrop === true ? 'Sí' : 'No'} · Enderezar: ${s.receiptStraighten === true ? 'Sí' : 'No'}`,
        pettycash: `Pantalla nueva: ${s.newPettyCashScreen === true ? 'Activa' : 'Apagada'} · Confianza: ${s.pettyCashReadConfidence === true ? 'Visible' : 'Oculta'}`,
        diagnostics: 'Guía de inicio · Suite automática · Loader',
        devtools: `SplitX (${s.splitxUrl ? 'Personalizada' : 'Oficial'}) · Modales y avisos`
    };
}

export function normalizeSearchText(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

export const SETTINGS_SEARCH_ITEMS = Object.freeze([
    {
        id: 'company-name',
        title: 'Nombre de la empresa',
        subtitle: 'Información principal de tu empresa u obra',
        category: 'General · Empresa y proyecto',
        icon: 'building',
        tab: 'general',
        section: 'company',
        focusId: 'companyName',
        keywords: 'empresa nombre compania negocio constructora'
    },
    {
        id: 'project-setup',
        title: 'Configurar proyecto',
        subtitle: 'Obra activa para organizar personal y Mini',
        category: 'General · Empresa y proyecto',
        icon: 'building',
        tab: 'general',
        section: 'company',
        focusId: 'settings-project-setup-btn',
        keywords: 'obra proyecto multiobra mini configurar'
    },
    {
        id: 'mini-operators',
        title: 'Encargados de Mini',
        subtitle: 'Administrar los encargados de la obra',
        category: 'General · Empresa y proyecto',
        icon: 'building',
        tab: 'general',
        section: 'company',
        focusId: 'settings-mini-operators-btn',
        keywords: 'operadores permisos mini encargados'
    },
    {
        id: 'voice-settings',
        title: 'Voz, pronunciaciones y audios',
        subtitle: 'Reconocimiento de voz, grabaciones y notas de préstamos',
        category: 'General · Voz',
        icon: 'mic',
        tab: 'general',
        section: null,
        action: 'open-voice-settings',
        keywords: 'voz dictado microfono audio grabaciones pronunciaciones alias'
    },
    {
        id: 'visual-theme',
        title: 'Tema visual y alto contraste',
        subtitle: 'Material 3 Oscuro y Alto contraste (solo en Ajustes)',
        category: 'General · Apariencia e interfaz',
        icon: 'palette',
        tab: 'general',
        section: 'appearance',
        focusId: 'settingsVisualTheme-dark',
        keywords: 'tema color oscuro claro alto contraste material obra apariencia visual'
    },
    {
        id: 'legacy-navigation',
        title: 'Usar menú superior clásico',
        subtitle: 'Cambia entre pestañas arriba o barra flotante inferior',
        category: 'General · Apariencia e interfaz',
        icon: 'sliders',
        tab: 'general',
        section: 'appearance',
        focusId: 'legacyNavigation',
        keywords: 'navegacion menu barra inferior superior clasico tabs'
    },
    {
        id: 'duplicate-alerts',
        title: 'Ocultar alertas de duplicados',
        subtitle: 'Mostrar u ocultar el aviso de conflictos en el menú',
        category: 'General · Apariencia e interfaz',
        icon: 'sliders',
        tab: 'general',
        section: 'appearance',
        focusId: 'hideDuplicateAlerts',
        keywords: 'duplicados alertas triangulo conflictos avisos'
    },
    {
        id: 'weather-bar',
        title: 'Barra de clima y ubicación',
        subtitle: 'Activa el pronóstico del clima en Asistencia',
        category: 'General · Apariencia e interfaz',
        icon: 'sliders',
        tab: 'general',
        section: 'appearance',
        focusId: 'weatherEnabled',
        keywords: 'clima weather pronostico temperatura api key coordenadas mapa'
    },
    {
        id: 'scroll-top-button',
        title: 'Botón para subir rápido',
        subtitle: 'Botón flotante para volver al inicio de la pantalla',
        category: 'General · Apariencia e interfaz',
        icon: 'sliders',
        tab: 'general',
        section: 'appearance',
        focusId: 'scrollTopButton',
        keywords: 'subir arriba scroll top boton flotante'
    },
    {
        id: 'icon-set',
        title: 'Estilo de iconos',
        subtitle: 'Cambia la colección visual de iconos en toda la app',
        category: 'General · Apariencia e interfaz',
        icon: 'sliders',
        tab: 'general',
        section: 'appearance',
        focusId: 'iconSet',
        keywords: 'iconos unicode lucide phosphor tabler bootstrap estilo tema'
    },
    {
        id: 'scrollbar-mode',
        title: 'Mini-mapa de barra lateral',
        subtitle: 'Indicadores de ausencias y extras al desplazarse',
        category: 'General · Apariencia e interfaz',
        icon: 'sliders',
        tab: 'general',
        section: 'appearance',
        focusId: 'scrollbarMode',
        keywords: 'minimapa scrollbar desplazamiento scroll barra lateral'
    },
    {
        id: 'attendance-watermarks',
        title: 'Marca de agua en asistencia',
        subtitle: 'Número de empleado o icono del puesto en tarjetas',
        category: 'General · Asistencia y tarjetas',
        icon: 'clipboard',
        tab: 'general',
        section: 'attendance',
        focusId: 'attendancePositionWatermarks',
        keywords: 'marca agua tarjetas asistencia puesto numero icono presente'
    },
    {
        id: 'attendance-deficit',
        title: 'Déficit en tarjetas de asistencia',
        subtitle: 'Mostrar horas o días faltantes en cada trabajador',
        category: 'General · Asistencia y tarjetas',
        icon: 'clipboard',
        tab: 'general',
        section: 'attendance',
        focusId: 'showAttendanceCardDeficit',
        keywords: 'deficit faltante tarjetas asistencia dias horas unidad'
    },
    {
        id: 'loans-capacity',
        title: 'Indicador de capacidad de préstamos',
        subtitle: 'Medidor circular o barra multicapa en cuentas',
        category: 'General · Préstamos',
        icon: 'creditCard',
        tab: 'general',
        section: 'loans',
        focusId: 'settings-loans-capacity',
        keywords: 'prestamos capacidad gauge medidor barra multicapa retencion'
    },
    {
        id: 'loans-density',
        title: 'Métricas rápidas de préstamos',
        subtitle: 'Vista completa de 4 tarjetas o minimalista de 2',
        category: 'General · Préstamos',
        icon: 'creditCard',
        tab: 'general',
        section: 'loans',
        focusId: 'settings-loans-kpi',
        keywords: 'prestamos metricas densidad tarjetas saldo descuento minimalista'
    },
    {
        id: 'help-tooltips',
        title: 'Ayuda contextual (Tooltips)',
        subtitle: 'Controla cuándo aparecen los globos de ayuda',
        category: 'General · Ayuda y mantenimiento',
        icon: 'wrench',
        tab: 'general',
        section: 'maintenance',
        focusId: 'helpModeSelect',
        keywords: 'ayuda tooltips globos consejos restablecer'
    },
    {
        id: 'mini-review-mode',
        title: 'Revisión de asistencia de Mini',
        subtitle: 'Revisión guiada o comparación en lista y coincidencias',
        category: 'General · Ayuda y mantenimiento',
        icon: 'wrench',
        tab: 'general',
        section: 'maintenance',
        focusId: 'settings-mini-review-mode',
        keywords: 'mini asistencia revision alias coincidencias borrar'
    },
    {
        id: 'install-app',
        title: 'Instalar aplicación (PWA)',
        subtitle: 'Instala la app en tu pantalla de inicio o consulta pasos manuales',
        category: 'General · Aplicación y actualizaciones',
        icon: 'download',
        tab: 'general',
        section: 'app',
        focusId: 'install-pwa-button',
        keywords: 'instalar instalacion app pwa pantalla inicio escritorio telefono'
    },
    {
        id: 'about-updates',
        title: 'Versión, actualizaciones y modo Pruebas',
        subtitle: 'Consulta la versión actual, novedades, actualizaciones o activa Pruebas',
        category: 'General · Aplicación y actualizaciones',
        icon: 'info',
        tab: 'general',
        section: 'app',
        focusId: 'settings-check-updates-btn',
        keywords: 'version novedades actualizar actualizacion actualizaciones sw desarrollador pruebas tests 7 toques'
    },
    {
        id: 'repair-interface',
        title: 'Reparar interfaz',
        subtitle: 'Renueva los archivos de la app conservando tus datos',
        category: 'General · Aplicación y actualizaciones',
        icon: 'wrench',
        tab: 'general',
        section: 'app',
        focusId: 'settings-repair-app-btn',
        keywords: 'reparar cache interfaz ui pantalla archivos'
    },
    {
        id: 'support-logs',
        title: 'Log de errores y dirección de SA',
        subtitle: 'Exporta el registro técnico y consulta la dirección de conexión',
        category: 'General · Ayuda, Mini y soporte',
        icon: 'wrench',
        tab: 'general',
        section: 'maintenance',
        focusId: 'settings-export-errors-btn',
        keywords: 'log errores soporte direccion pagina origen url conexion'
    },
    {
        id: 'pay-period',
        title: 'Período de pago y día de corte',
        subtitle: 'Inicio, duración en días, día de pago y avanzar período',
        category: 'Calendario · Pagos',
        icon: 'calendar',
        tab: 'calendar',
        section: null,
        focusId: 'settingsPeriodStart',
        keywords: 'periodo pago corte fechas duracion dias avanzar nomina calendario'
    },
    {
        id: 'holidays-calendar',
        title: 'Días festivos y calendario',
        subtitle: 'Marca o quita feriados directamente en el calendario',
        category: 'Calendario · Festivos',
        icon: 'calendar',
        tab: 'calendar',
        section: null,
        focusId: 'settingsPeriodStart',
        keywords: 'feriados festivos calendario dias no laborables'
    },
    {
        id: 'hours-factors',
        title: 'Horas laborales, factores y deducción',
        subtitle: 'Horas por día, extra, feriado, descanso y deducción %',
        category: 'Calendario · Nómina y horas',
        icon: 'calendar',
        tab: 'calendar',
        section: null,
        focusId: 'regularHoursPerDay',
        keywords: 'horas factor extra feriado descanso deduccion porcentaje nomina'
    },
    {
        id: 'cloud-sync',
        title: 'Sincronización en la nube y frecuencia',
        subtitle: 'Sincronizar ahora, copias automáticas y cadencia',
        category: 'Datos · Nube',
        icon: 'cloud',
        tab: 'data',
        section: 'cloud',
        focusId: 'backupFrequency',
        requiresAuth: true,
        keywords: 'nube firebase google sincronizar copias automaticas cadencia frecuencia'
    },
    {
        id: 'cloud-snapshots',
        title: 'Versiones de respaldo (Snapshots)',
        subtitle: 'Restaurar o eliminar copias guardadas en la nube',
        category: 'Datos · Versiones',
        icon: 'history',
        tab: 'data',
        section: 'snapshots',
        focusId: 'settings-snapshots-panel',
        requiresAuth: true,
        keywords: 'snapshots versiones respaldo restaurar copias historial'
    },
    {
        id: 'local-storage-json',
        title: 'Almacenamiento y archivo de respaldo .json',
        subtitle: 'Espacio usado, IndexedDB vs Local y exportar o importar',
        category: 'Datos · Almacenamiento',
        icon: 'hardDrive',
        tab: 'data',
        section: 'storage',
        focusId: 'settings-export-json-btn',
        keywords: 'almacenamiento espacio indexeddb localstorage respaldo json exportar importar'
    },
    {
        id: 'supabase-publication',
        title: 'Conexiones con Supabase',
        subtitle: 'Vincular la obra activa o actualizar los datos de una obra existente',
        category: 'General · Conexiones',
        icon: 'cloud',
        tab: 'general',
        section: 'connections',
        focusId: 'settings-supabase-btn',
        keywords: 'supabase publicar sincronizar obra existente vincular enlace conectar personal sueldos préstamos mini revisiones mi asistencia'
    },
    {
        id: 'connections-attendance',
        title: 'Recibir asistencia revisada',
        subtitle: 'Comparar jornadas y puestos de Mini y Revisiones',
        category: 'General · Conexiones',
        icon: 'clipboard',
        tab: 'general',
        section: 'connections',
        focusId: 'settings-confirmed-days-btn',
        keywords: 'importar conciliación asistencia horas días revisiones mini conflictos'
    },
    {
        id: 'private-backups',
        title: 'Mis copias privadas en Supabase',
        subtitle: 'Guardar, descargar o recuperar el archivo de todas las obras',
        category: 'Datos · Almacenamiento',
        icon: 'cloud',
        tab: 'data',
        section: 'storage',
        focusId: 'settings-private-backups-btn',
        keywords: 'backup archivo json restaurar copia privada'
    },
    {
        id: 'data-health',
        title: 'Salud de datos, duplicados y limpieza',
        subtitle: 'Unir empleados repetidos, obras e historial huérfano',
        category: 'Datos · Salud',
        icon: 'shield',
        tab: 'data',
        section: 'health',
        focusId: 'settings-duplicates-btn',
        keywords: 'duplicados fichas salud obras conciliacion huerfano limpiar borrados'
    },
    {
        id: 'data-danger',
        title: 'Reemplazar datos y borrado total',
        subtitle: 'Sobrescribir nube/dispositivo o borrar datos locales',
        category: 'Datos · Avanzado',
        icon: 'alertTriangle',
        tab: 'data',
        section: 'danger',
        focusId: 'settings-delete-local-btn',
        keywords: 'borrar eliminar reemplazar nube local peligro reset'
    },
    {
        id: 'tests-nav-nfc',
        title: 'Barra inferior de prueba y NFC',
        subtitle: 'Barra de 5 posiciones y lectura de tarjetas NFC',
        category: 'Pruebas · Funciones en prueba',
        icon: 'sliders',
        tab: 'tests',
        section: 'navigation',
        focusId: 'newBottomNav',
        requiresDev: true,
        keywords: 'pruebas tests desarrollador barra inferior navegacion nfc tarjeta'
    },
    {
        id: 'tests-camera',
        title: 'Cámara de facturas, recorte y enderezado',
        subtitle: 'Versión 2.0/2.1, recorte automático y diagnóstico local',
        category: 'Pruebas · Funciones en prueba',
        icon: 'camera',
        tab: 'tests',
        section: 'camera',
        focusId: 'newReceiptCamera',
        requiresDev: true,
        keywords: 'pruebas tests desarrollador camara facturas 2.1 recorte enderezar'
    },
    {
        id: 'tests-pettycash',
        title: 'Caja chica experimental y seguridad de lectura',
        subtitle: 'Pantalla nueva de Caja chica e indicador de confianza',
        category: 'Pruebas · Funciones en prueba',
        icon: 'creditCard',
        tab: 'tests',
        section: 'pettycash',
        focusId: 'newPettyCashScreen',
        requiresDev: true,
        keywords: 'pruebas tests desarrollador caja chica pantalla nueva confianza lectura'
    },
    {
        id: 'tests-diagnostics',
        title: 'Guía de inicio, suite automática y loader',
        subtitle: 'Comprobar aplicación y simulación de pantalla de carga',
        category: 'Pruebas · Diagnóstico y herramientas',
        icon: 'shield',
        tab: 'tests',
        section: 'diagnostics',
        focusId: 'settings-diagnostics-tools',
        requiresDev: true,
        keywords: 'pruebas tests diagnostico suite automatica guia inicio onboarding loader'
    },
    {
        id: 'tests-devtools',
        title: 'SplitX y vista previa de modales y avisos',
        subtitle: 'URL personalizada de SplitX y muestras de desarrollo',
        category: 'Pruebas · Diagnóstico y herramientas',
        icon: 'wrench',
        tab: 'tests',
        section: 'devtools',
        focusId: 'settings-development-tools',
        requiresDev: true,
        keywords: 'pruebas tests desarrollador splitx modales notificaciones vista previa'
    }
]);

export function searchSettings(query, { developerMode = false, signedIn = false } = {}) {
    const clean = normalizeSearchText(query);
    if (!clean) return [];
    const tokens = clean.split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];

    const matches = [];
    for (const item of SETTINGS_SEARCH_ITEMS) {
        if (item.requiresDev && !developerMode) continue;
        if (item.requiresAuth && !signedIn) continue;

        const titleNorm = normalizeSearchText(item.title);
        const haystack = normalizeSearchText([
            item.title,
            item.subtitle,
            item.category,
            item.keywords
        ].join(' '));

        if (!tokens.every(token => haystack.includes(token))) continue;

        let score = 0;
        if (titleNorm.startsWith(clean)) score = 3;
        else if (titleNorm.includes(clean)) score = 2;
        else if (tokens.every(token => titleNorm.includes(token))) score = 1;

        matches.push({ item, score });
    }

    matches.sort((a, b) => b.score - a.score);
    return matches.slice(0, 10).map(entry => entry.item);
}
