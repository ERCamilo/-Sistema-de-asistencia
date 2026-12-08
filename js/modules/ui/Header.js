import '../utils/DelegatedEvents.js';
import icons from './IconSystem.js';
import { escapeHTML, escapeAttr, safeUrl } from '../utils/Sanitize.js'; // REQ-R1B-01
import { isProjectsEnabled } from '../config/FeatureFlags.js';

// ============================================
// 🎯 EVENT DELEGATION (data-header-action)
// ============================================
const _HEADER_ACTION_MAP = {
    'export-data': () => window.exportData?.(),
    'open-p2p-transfer': () => window.openP2PRosterTransfer?.(),
    'open-projects': () => window.openProjectListModal?.(),
    'change-tab': (tab) => window.changeTab?.(tab)
};

function _handleHeaderClick(e) {
    const target = e.target.closest('[data-header-action]');
    if (!target) return;
    const action = target.dataset.headerAction;
    if (!Object.hasOwn(_HEADER_ACTION_MAP, action)) return;
    const handler = _HEADER_ACTION_MAP[action];
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    handler(arg, target, e);
}

let _headerDelegationAttached = false;
function _attachHeaderDelegation() {
    if (_headerDelegationAttached) return;
    document.addEventListener('click', _handleHeaderClick);
    _headerDelegationAttached = true;
}
_attachHeaderDelegation();

/**
 * Componente Header - Rediseñado según referencia visual
 * Proporciona el encabezado principal con logo, sincronización y acciones.
 */
// Map of tab id → subtitle shown below the company name. Helps the user
// always know where they are in the app, especially with the sidebar
// active. Falls back to '' for unknown tabs.
const _HEADER_SUBTITLE = {
    'attendance': 'Asistencia',
    'employees': 'Personal',
    'positions': 'Personal · Puestos',
    'employee-report': 'Reportes',
    'dashboard': 'Reportes',
    'export': 'Nómina',
    'settings': 'Ajustes'
};

// Zona de cuenta a la derecha del header.
//  - Con sesión: el avatar/pill es la PUERTA al Centro de Sincronización
//    (antes era decorativo, sin función). Cerrar sesión vive dentro del CS.
//  - Sin sesión: un botón "Iniciar sesión" que abre el modal explicativo.
function _renderUserPill() {
    const u = (typeof window !== 'undefined') ? window.currentUser : null;
    if (!u) {
        return `<button type="button" class="header-login-btn" data-app-fn="openLoginModal"
                    aria-label="Iniciar sesión" title="Iniciar sesión con Google">
                    <span class="header-icon-emoji">👤</span>
                    <span class="header-login-text">Iniciar sesión</span>
                </button>`;
    }
    const displayName = String(u.displayName || u.email || 'Usuario');
    // Compact name: "Erlin C." from "Erlin Camilo"
    const parts = displayName.split(/\s+/).filter(Boolean);
    const compact = parts.length >= 2
        ? `${parts[0]} ${parts[1][0]}.`
        : parts[0] || 'Usuario';
    const initials = (parts[0]?.[0] || 'U').toUpperCase() + (parts[1]?.[0] || '').toUpperCase();
    const photoURL = u.photoURL
        || u.providerData?.find((provider) => provider?.photoURL)?.photoURL
        || '';
    const safePhotoURL = safeUrl(photoURL); // REQ-R1B-01
    const avatar = `
        <span class="header-user-avatar" aria-hidden="true">
            <span class="header-user-initials">${escapeHTML(initials)}</span>
            ${safePhotoURL
                ? `<img src="${escapeAttr(safePhotoURL)}" alt="" class="header-user-avatar-img"
                        referrerpolicy="no-referrer" decoding="async" data-img-fallback="remove">`
                : ''}
        </span>
    `;
    return `<button type="button" class="header-user-pill" data-app-fn="openSyncCenterModal"
                title="${escapeAttr(displayName)} — abrir Centro de Sincronización"
                aria-label="Cuenta y sincronización">
                ${avatar}
                <span class="header-user-name">${escapeHTML(compact)}</span>
            </button>`;
}

export const Header = ({
    companyName,
    activeProjectName,
    SyncIndicator,
    openNotesCenter,
    exportData,
    activeTab,
    changeTab,
    legacyNavigation
}) => {
    const subtitle = Object.hasOwn(_HEADER_SUBTITLE, activeTab) ? _HEADER_SUBTITLE[activeTab] : ''; // REQ-R1B-01
    // F1 R02: compact persistent active-project indicator. Flag OFF ⇒ hidden
    // (legacy header byte-identical). Uses text/SVG, no emoji.
    let showProjectName = '';
    try {
        if (isProjectsEnabled() && activeProjectName && String(activeProjectName).trim()) {
            showProjectName = String(activeProjectName).trim();
        }
    } catch (_) { showProjectName = ''; }
    const projectIndicator = showProjectName ? `
        <button type="button" class="header-project-indicator" data-active-project-indicator
             data-header-action="open-projects" aria-haspopup="dialog"
             title="Abrir menú de obras · ${escapeAttr(showProjectName)}"
             aria-label="Abrir menú de obras. Obra activa: ${escapeAttr(showProjectName)}">
            <svg class="header-project-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 20V7l8-4 8 4v13"></path>
                <path d="M8 20v-5h8v5"></path>
            </svg>
            <span class="header-project-name">${escapeHTML(showProjectName)}</span>
        </button>` : '';
    return `
        <header class="header glass-effect">
            <div class="container">
                <div class="header-content">
                    <div class="header-left">
                        <div class="header-logo">C</div>
                        <div class="header-brand-block">
                            <h1 class="company-name">${escapeHTML(companyName || 'Contrutek')}</h1>
                            ${subtitle ? `<div class="header-context-sub">${escapeHTML(subtitle)}</div>` : ''}
                        </div>
                        ${projectIndicator}
                    </div>
                    <div class="header-right">
                        ${(typeof window !== 'undefined' && typeof window.renderSyncStatusBadgeForHeader === 'function')
                            ? window.renderSyncStatusBadgeForHeader()
                            : ''}

                        ${window._systemAlerts ? window._systemAlerts.renderAlertButton() : ''}

                        <button class="header-p2p-indicator" id="header-p2p-indicator" type="button" data-header-action="open-p2p-transfer" data-p2p-state="unlinked" aria-label="Mini no vinculado. Abrir Transferencias" title="Mini no vinculado · Transferencias">
                            <span class="header-p2p-ring" aria-hidden="true">
                                <img class="header-p2p-app-icon" src="./mini-app-icon.svg" alt="" decoding="async">
                                <span class="header-p2p-state-dot"></span>
                                <span class="header-p2p-online-badge" data-p2p-online-badge hidden></span>
                                <span class="header-p2p-notification-badge" data-p2p-header-badge hidden></span>
                            </span>
                        </button>

                        <button class="header-icon-btn primary" type="button" data-header-action="export-data" aria-label="Exportar Backup" title="Exportar Backup">
                            <svg class="header-export-icon" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M12 3v12"></path>
                                <path d="m7 8 5-5 5 5"></path>
                                <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"></path>
                            </svg>
                        </button>

                        ${_renderUserPill()}
                    </div>
                </div>

                ${legacyNavigation ? `
                <div class="nav-tabs-container">
                    <div class="nav-tabs">
                        <button class="nav-tab ${activeTab === 'attendance' ? 'active' : ''}" type="button" data-header-action="change-tab" data-value="attendance">
                            ${icons.get('attendance', { size: 18 })}<span class="tab-text"> Asistencia</span>
                        </button>
                        <button class="nav-tab ${activeTab === 'employees' ? 'active' : ''}" type="button" data-header-action="change-tab" data-value="employees">
                            ${icons.get('personnel', { size: 18 })}<span class="tab-text"> Personal</span>
                        </button>
                        <button class="nav-tab ${activeTab === 'employee-report' ? 'active' : ''}" type="button" data-header-action="change-tab" data-value="employee-report">
                            ${icons.get('reports', { size: 18 })}<span class="tab-text"> Reportes</span>
                        </button>
                        <button class="nav-tab ${activeTab === 'export' ? 'active' : ''}" type="button" data-header-action="change-tab" data-value="export">
                            ${icons.get('payroll', { size: 18 })}<span class="tab-text"> Nómina</span>
                        </button>
                        <button class="nav-tab ${activeTab === 'settings' ? 'active' : ''}" type="button" data-header-action="change-tab" data-value="settings">
                            ${icons.get('settings', { size: 18 })}<span class="tab-text"> Ajustes</span>
                        </button>
                    </div>
                </div>
                ` : ''}
            </div>
        </header>
    `;
};
