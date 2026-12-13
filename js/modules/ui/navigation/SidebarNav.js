import { getScopedSidebarCounters } from '../../features/projects/EntityProjectScope.js';
import { APP_CONFIG } from '../../config/Config.js';
import { BUILD } from '../../config/BuildInfo.js';
import { formatBuild } from '../../utils/BuildVersion.js';
import { html, unsafeHtml } from '../../utils/SafeHtml.js';
import { shellIcon } from '../IconSystem.js';

function badge(count) {
    return count > 0 ? html`<span class="sidebar-badge">${count}</span>` : '';
}

function item({ label, icon, action, arg, active, count, controls, expanded }) {
    return html`<button type="button" class="sidebar-item ${active ? 'active' : ''}"
        data-app-fn="${action}" data-arg="${arg}" aria-label="${label}${count > 0 ? ' ' + count : ''}" title="${label}"
        ${controls ? html`aria-controls="${controls}" aria-expanded="${String(expanded)}"` : ''}>
        <span class="sidebar-icon">${unsafeHtml(shellIcon(icon), 'SVG estático de IconSystem')}</span>
        <span class="sidebar-label">${label}</span>
        ${badge(count)}
        ${controls ? html`<span class="sidebar-chevron ${expanded ? 'is-open' : ''}">
            ${unsafeHtml(shellIcon('chevron'), 'SVG estático de IconSystem')}</span>` : ''}
    </button>`;
}

function submenu(id, expanded, items) {
    return html`<div id="${id}" class="sidebar-subitems-wrapper ${expanded ? 'is-open' : ''}" ${expanded ? '' : 'inert'}>
        <div class="sidebar-subitems">${items.map(item)}</div>
    </div>`;
}

function personalItems(state) {
    const active = state.activeTab === 'employees' || state.activeTab === 'positions';
    const expanded = state.sidebarPersonalOpen ?? active;
    const controls = 'sidebar-personal-submenu';
    const view = state.employeeViewMode || 'employees';
    return [
        item({ label: 'Personal', icon: 'personnel', action: 'toggleSidebarPersonal', active, controls, expanded }),
        submenu(controls, expanded, [
            { label: 'Empleados', icon: 'personnel', action: 'openEmpleadosPersonal', active: active && view === 'employees' },
            { label: 'Líderes', icon: 'key', action: 'openLideresPersonal', active: active && view === 'leaders' },
            { label: 'Puestos', icon: 'briefcase', action: 'openPuestosPersonal', active: active && view === 'positions' }
        ])
    ];
}

function financialItems(state, loans) {
    const payroll = state.activeTab === 'export';
    const cash = state.activeTab === 'pettycash';
    const active = payroll || cash;
    const expanded = state.sidebarFinancialOpen ?? active;
    const controls = 'sidebar-financial-submenu';
    const mode = state.payrollViewMode || 'generator';
    return [
        item({ label: 'Financiero', icon: 'calculator', action: 'toggleSidebarFinancial', active, controls, expanded, count: expanded ? 0 : loans }),
        submenu(controls, expanded, [
            { label: 'Nómina', icon: 'dollar', action: 'openNomina', active: payroll && mode === 'generator' },
            { label: 'Préstamos / Adelantos', icon: 'credit-card', action: 'openCuentasPorCobrar', active: payroll && mode === 'ledger', count: loans },
            { label: 'Historial', icon: 'history', action: 'openHistorialNomina', active: payroll && mode === 'history' },
            { label: 'Caja Chica', icon: 'dollar', action: 'changeTab', arg: 'pettycash', active: cash }
        ])
    ];
}

function settingsItems(state) {
    const tab = state.activeTab === 'settings' ? state.settingsActiveTab || 'general' : '';
    return [
        { label: 'Ajustes', icon: 'settings', action: 'openAjustesGenerales', active: !!tab && tab !== 'calendar' && tab !== 'data' },
        { label: 'Calendario', icon: 'calendar', action: 'openCalendarioAjustes', active: tab === 'calendar' },
        { label: 'Datos', icon: 'save', action: 'openDatosAjustes', active: tab === 'data' }
    ].map(item);
}

export function SidebarNavigation(state, scope) {
    const { activeEmployees, activeLoans } = getScopedSidebarCounters(state, scope);
    const reports = state.activeTab === 'employee-report' || state.activeTab === 'dashboard';
    return String(html`<nav class="app-sidebar" aria-label="Navegación principal">
        <div class="sidebar-brand-box"><img src="feature_graphic (Custom) (1).jpeg" alt="Contrutek"></div>
        ${item({ label: 'Asistencia', icon: 'attendance', action: 'changeTab', arg: 'attendance', active: state.activeTab === 'attendance', count: activeEmployees })}
        ${personalItems(state)}
        ${item({ label: 'Reportes', icon: 'reports', action: 'changeTab', arg: 'employee-report', active: reports })}
        ${financialItems(state, activeLoans)}
        <div class="sidebar-divider"></div>
        <div class="sidebar-section">Sistema</div>
        ${settingsItems(state)}
        <div class="sidebar-foot">
            <span class="sidebar-foot-dot"></span>
            <div>
                <div class="sidebar-foot-title">v${APP_CONFIG.VERSION}</div>
                <div class="sidebar-foot-sub">build ${formatBuild(BUILD).display}</div>
            </div>
        </div>
    </nav>`);
}
