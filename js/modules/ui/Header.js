import '../utils/DelegatedEvents.js';
import { logoSource, openNotices, editLogo } from './HeaderMenus.js';
import { shellIcon } from './IconSystem.js';
import { escapeHTML, escapeAttr, safeUrl } from '../utils/Sanitize.js'; // REQ-R1B-01
import { isProjectsEnabled } from '../config/FeatureFlags.js';

// ============================================
// 🎯 EVENT DELEGATION (data-header-action)
// ============================================
const _HEADER_ACTION_MAP = {
    'notifications': openNotices,
    'logo': editLogo,
    'export-data': () => window.exportData?.(),
    'open-p2p-transfer': () => window.openP2PRosterTransfer?.(),
    'open-projects': () => window.openProjectListModal?.()
};

function _handleHeaderClick(e) {
    const target = e.target.closest('[data-header-action]');
    if (!target) return;
    const action = target.dataset.headerAction;
    if (!Object.hasOwn(_HEADER_ACTION_MAP, action)) return;
    const handler = _HEADER_ACTION_MAP[action];
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    if (target.closest('.sa-shortcuts')) window.closeModal?.();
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
                    aria-label="Cuenta, Mini e iniciar sesión" title="Cuenta e inicio de sesión">
                    <span class="header-login-icon">${shellIcon('user')}</span>
                    <span class="header-login-text">Cuenta</span>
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

function renderHeaderActions() {
    return `<button class="header-p2p-indicator" id="header-p2p-indicator" type="button" data-header-action="open-p2p-transfer" data-p2p-state="unlinked" aria-label="Mini no vinculado. Abrir Transferencias" title="Mini no vinculado · Transferencias">
                            <span class="header-p2p-ring" aria-hidden="true">
                                <img class="header-p2p-app-icon" src="./mini-app-icon.svg" alt="" decoding="async">
                                <span class="header-p2p-state-dot"></span>
                                <span class="header-p2p-online-badge" data-p2p-online-badge hidden></span>
                                <span class="header-p2p-notification-badge" data-p2p-header-badge hidden></span>
                            </span>
                            <span class="sa-mini-label">Mini</span>
                        </button>`;
}

export const Header = ({
    companyName,
    activeProjectName,
    activeTab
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
        <header class="header glass-effect sa-obra">
            <div class="container">
                <div class="header-content">
                    <div class="header-left">
                        <button type="button" class="header-logo" data-header-action="logo" aria-label="Cambiar logo de la empresa"
                            data-company="${escapeAttr(companyName || 'Contrutek')}">
                            <img src="${logoSource(companyName || 'Contrutek')}" alt="">
                        </button>
                        <div class="header-brand-block">
                            ${projectIndicator}
                            <div class="sa-context">
                                <h1 class="company-name">${escapeHTML(companyName || 'Contrutek')}</h1>
                                ${subtitle ? `<span class="header-context-sub"> · ${escapeHTML(subtitle)}</span>` : ''}
                            </div>
                        </div>
                    </div>
                    <div class="header-right">
                        ${(typeof window !== 'undefined' && typeof window.renderSyncStatusBadgeForHeader === 'function')
                            ? window.renderSyncStatusBadgeForHeader()
                            : ''}

                        ${renderHeaderActions()}
                        <sa-alerts>
                            <button class="sa-bell" type="button" data-header-action="notifications" aria-label="Notificaciones" aria-haspopup="dialog">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8 M10 21h4"/></svg>
                                <span></span>
                            </button>
                        </sa-alerts>
                        ${_renderUserPill()}
                    </div>
                </div>

            </div>
        </header>
    `;
};
