import { activeNavItem, navIcon, navSections, navigateToItem, rememberNavItem, sectionOfItem } from './BottomNav.js';
import { isDeveloperMode } from '../settings/DeveloperMode.js';

const COMPACT_KEY = 'sa.desktopNav.compact.v1';
const USAGE_KEY = 'sa.desktopNav.usage.v1';
const USAGE_LIMIT = 3;
const SUGGESTED = ['attendance-day', 'employees', 'payroll'];
const eligibleItems = sections => sections.flatMap(section => section.items).filter(item => item.id !== 'tests');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const panelIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>';

/** UI preferences are local only; no AppState writes or sync. The mobile
 * catalog remains the source of truth for destinations, glyphs and dev mode. */
export function createDesktopNav({ doc = document, win = window, getState = () => ({}) } = {}) {
    const storage = () => { try { return win.localStorage; } catch (_) { return null; } };
    let compact = false;
    try { compact = storage()?.getItem(COMPACT_KEY) === '1'; } catch (_) { /* optional */ }
    let open = null;
    let previousActive = undefined;
    let usage = {};
    try {
        const stored = JSON.parse(storage()?.getItem(USAGE_KEY) || '{}');
        for (const { id } of eligibleItems(navSections())) {
            if (Number.isSafeInteger(stored?.[id]) && stored[id] > 0) usage[id] = Math.min(stored[id], 1000000);
        }
    } catch (_) { /* almacenamiento opcional */ }
    function countVisit(id) {
        if (!eligibleItems(navSections()).some(item => item.id === id)) return;
        usage[id] = Math.min((usage[id] || 0) + 1, 1000000);
        try { storage()?.setItem(USAGE_KEY, JSON.stringify(usage)); } catch (_) { /* almacenamiento opcional */ }
    }
    const visibleSections = () => navSections({ devMode: isDeveloperMode(storage()) });
    const badge = n => Number.isFinite(n) && n > 0 ? `<span class="sidebar-badge">${n}</span>` : '';
    const toggleLabel = () => compact ? 'Mostrar segundo riel' : 'Ocultar segundo riel';

    function sync(root) {
        root.toggleAttribute('data-compact', compact);
        const toggle = root.querySelector('[data-dnav-toggle]');
        toggle.setAttribute('aria-expanded', String(!compact));
        toggle.setAttribute('aria-label', toggleLabel());
        toggle.title = toggleLabel();
        root.querySelectorAll('[data-dnav-section]').forEach(b => {
            const selected = open === b.dataset.dnavSection;
            b.classList.toggle('is-selected', selected && !compact);
            b.setAttribute('aria-expanded', String(selected && !compact));
        });
        const secondary = root.querySelector('.sidebar-secondary');
        secondary.toggleAttribute('inert', compact);
        secondary.setAttribute('aria-hidden', String(compact));
        root.querySelectorAll('[data-dnav-panel]').forEach(panel => {
            const visible = !compact && open === panel.dataset.dnavPanel;
            panel.hidden = !visible;
            panel.toggleAttribute('inert', !visible);
            panel.setAttribute('aria-hidden', String(!visible));
        });
    }

    function setCompact(value) {
        compact = value;
        try { storage()?.setItem(COMPACT_KEY, compact ? '1' : '0'); } catch (_) { /* optional */ }
    }

    function click(event) {
        const target = event.target.closest?.('[data-dnav-toggle],[data-dnav-section],[data-dnav-item],[data-dnav-frequent]');
        const root = target?.closest('.app-sidebar');
        if (!root) return;
        if (target.hasAttribute('data-dnav-toggle')) {
            setCompact(!compact);
            if (!compact && !open) open = sectionOfItem(activeNavItem(getState())) || 'asistencia';
            sync(root);
        } else if (target.hasAttribute('data-dnav-section')) {
            const section = target.dataset.dnavSection;
            if (compact) setCompact(false);
            open = section;
            sync(root);
        } else {
            const item = target.dataset.dnavItem || target.dataset.dnavFrequent;
            if (target.closest('[inert]')) return;
            if (!visibleSections().some(s => s.items.some(i => i.id === item))) return;
            rememberNavItem(item, { win });
            if (item !== activeNavItem(getState())) navigateToItem(item, { win, state: getState() });
        }
    }
    doc.addEventListener('click', click);

    function render(state, { activeEmployees = 0, activeLoans = 0, version = '', build = '' } = {}) {
        const sections = visibleSections();
        const item = activeNavItem(state);
        const active = sections.some(s => s.items.some(i => i.id === item)) ? item : null;
        const activeSection = sectionOfItem(active);
        if (previousActive !== active) {
            if (previousActive !== undefined && active) countVisit(active);
            open = activeSection || 'asistencia';
            previousActive = active;
        }
        const eligible = eligibleItems(sections);
        const ranked = eligible.filter(entry => usage[entry.id] > 0)
            .sort((a, b) => usage[b.id] - usage[a.id]).slice(0, USAGE_LIMIT);
        const suggested = ranked.length === 0;
        const frequent = suggested ? SUGGESTED.map(id => eligible.find(entry => entry.id === id)).filter(Boolean) : ranked;
        return `<aside class="app-sidebar"${compact ? ' data-compact' : ''} aria-label="Navegación principal">
            <div class="sidebar-primary">
                <div class="sidebar-rail-brand"><img src="icon.svg" alt="Sistema de Asistencia" width="44" height="44"></div>
                <nav class="sidebar-groups" aria-label="Secciones">
                    ${sections.map(section => {
                        const expanded = !compact && open === section.id;
                        const groupActive = activeSection === section.id;
                        const groupBadge = section.id === 'asistencia' ? activeEmployees : section.id === 'finanzas' ? activeLoans : 0;
                        return `<button type="button" class="sidebar-item sidebar-group-button${groupActive ? ' active' : ''}${expanded ? ' is-selected' : ''}" data-dnav-section="${section.id}" aria-label="${escape(section.label)}${groupBadge > 0 ? ', ' + groupBadge + (section.id === 'asistencia' ? ' trabajadores activos' : ' préstamos activos') : ''}" title="${escape(section.label)}" aria-expanded="${expanded}" aria-controls="desktop-nav-${section.id}">
                            <span class="sidebar-icon">${navIcon(section.id)}</span><span class="sidebar-label">${escape(section.label)}</span>
                        </button>`;
                    }).join('')}
                </nav>
                <button type="button" class="sidebar-toggle" data-dnav-toggle aria-label="${toggleLabel()}" title="${toggleLabel()}" aria-expanded="${!compact}" aria-controls="desktop-nav-sections">${panelIcon}</button>
            </div>
            <div class="sidebar-secondary" id="desktop-nav-sections" aria-hidden="${compact}"${compact ? ' inert' : ''}>
                <nav class="sidebar-frequent" aria-label="Pantallas más usadas">
                    <div class="sidebar-frequent-heading"><span>Más usadas</span>${suggested ? '<span class="sidebar-frequent-hint">Sugeridas</span>' : ''}</div>
                    <div class="sidebar-subitems">${frequent.map(entry => `<button type="button" class="sidebar-item sidebar-child${entry.id === active ? ' active' : ''}" data-dnav-frequent="${entry.id}" aria-label="${escape(entry.id === 'attendance-day' ? 'Asistencia diaria' : entry.id === 'attendance-week' ? 'Asistencia semanal' : entry.label)}" title="${escape(entry.desc)}"${entry.id === active ? ' aria-current="page"' : ''}>
                        <span class="sidebar-icon">${navIcon(entry.id)}</span><span class="sidebar-label">${escape(entry.id === 'attendance-day' ? 'Asistencia diaria' : entry.id === 'attendance-week' ? 'Asistencia semanal' : entry.label)}</span>
                    </button>`).join('')}</div>
                </nav>
                ${sections.map(section => {
                    const expanded = !compact && open === section.id;
                    const groupBadge = section.id === 'asistencia' ? activeEmployees : section.id === 'finanzas' ? activeLoans : 0;
                    return `<nav id="desktop-nav-${section.id}" data-dnav-panel="${section.id}" class="sidebar-panel" aria-label="${escape(section.label)}" aria-hidden="${!expanded}"${expanded ? '' : ' hidden inert'}>
                        <div class="sidebar-panel-heading"><span>${escape(section.label)}</span>${badge(groupBadge)}</div>
                        <div class="sidebar-subitems">${section.items.map(entry => `<button type="button" class="sidebar-item sidebar-child${entry.id === active ? ' active' : ''}" data-dnav-item="${entry.id}" aria-label="${escape(entry.label)}" title="${escape(entry.desc)}"${entry.id === active ? ' aria-current="page"' : ''}>
                            <span class="sidebar-icon">${navIcon(entry.id)}</span><span class="sidebar-label">${escape(entry.label)}</span>${entry.id === 'loans' ? badge(activeLoans) : ''}
                        </button>`).join('')}</div>
                    </nav>`;
                }).join('')}
                <div class="sidebar-foot" title="Versión ${escape(version)} · build ${escape(build)}">
                    <div class="sidebar-foot-details"><div class="sidebar-foot-title">v${escape(version)}</div><div class="sidebar-foot-sub">build ${escape(build)}</div></div>
                </div>
            </div>
        </aside>`;
    }
    return { render, destroy: () => doc.removeEventListener('click', click) };
}
