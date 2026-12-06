import { activeNavItem, navIcon, navSections, navigateToItem, rememberNavItem, sectionOfItem } from './BottomNav.js';
import { isDeveloperMode } from '../settings/DeveloperMode.js';

const COMPACT_KEY = 'sa.desktopNav.compact.v1';
const USAGE_KEY = 'sa.desktopNav.usage.v1';
const PIN_KEY = 'sa.desktopNav.pinned.v1';
const PIN_LIMIT = 3;
const USAGE_LIMIT = 3;
const SUGGESTED = ['attendance-day', 'employees', 'payroll'];
const eligibleItems = sections => sections.flatMap(section => section.items).filter(item => item.id !== 'tests');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pinIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 5 5-3 1-3 5v3l-2 2-8-8 2-2h3l5-3 1-3ZM9 15l-6 6"/></svg>';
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
    let pinned = [];
    try {
        const stored = JSON.parse(storage()?.getItem(PIN_KEY) || '[]');
        const eligible = eligibleItems(navSections()).map(item => item.id);
        if (Array.isArray(stored)) pinned = [...new Set(stored.filter(id => eligible.includes(id)))].slice(0, PIN_LIMIT);
    } catch (_) { /* almacenamiento opcional */ }
    const itemLabel = entry => entry.id === 'attendance-day' ? 'Asistencia diaria' : entry.id === 'attendance-week' ? 'Asistencia semanal' : entry.label;
    const pinLabel = (id, label) => (pinned.includes(id) ? 'Desfijar ' : 'Fijar ') + label;
    const pinButton = entry => entry.id === 'tests' ? '' : `<button type="button" class="sidebar-pin" data-dnav-pin="${entry.id}" aria-pressed="${pinned.includes(entry.id)}" aria-label="${escape(pinLabel(entry.id, itemLabel(entry)))}" title="${escape(pinLabel(entry.id, itemLabel(entry)))}">${pinIcon}</button>`;

    function shortcuts(sections, active) {
        const eligible = eligibleItems(sections);
        const fixed = pinned.map(id => eligible.find(entry => entry.id === id)).filter(Boolean);
        const available = eligible.filter(entry => !pinned.includes(entry.id));
        const ranked = available.filter(entry => usage[entry.id] > 0)
            .sort((a, b) => usage[b.id] - usage[a.id]).slice(0, USAGE_LIMIT);
        const suggested = !eligible.some(entry => usage[entry.id] > 0);
        const frequent = suggested ? SUGGESTED.map(id => available.find(entry => entry.id === id)).filter(Boolean) : ranked;
        const row = (entry, type) => `<div class="sidebar-shortcut-row"><button type="button" class="sidebar-item sidebar-child${entry.id === active ? ' active' : ''}" data-dnav-${type}="${entry.id}" aria-label="${escape(itemLabel(entry))}" title="${escape(entry.desc)}"${entry.id === active ? ' aria-current="page"' : ''}><span class="sidebar-icon">${navIcon(entry.id)}</span><span class="sidebar-label">${escape(itemLabel(entry))}</span></button>${pinButton(entry)}</div>`;
        return `${fixed.length ? `<nav class="sidebar-frequent sidebar-pinned" aria-label="Pantallas fijadas"><div class="sidebar-frequent-heading"><span>Favoritas</span><span class="sidebar-frequent-hint">${fixed.length}/${PIN_LIMIT}</span></div><div class="sidebar-subitems">${fixed.map(entry => row(entry, 'pinned')).join('')}</div></nav>` : ''}
        ${!fixed.length && frequent.length ? `<nav class="sidebar-frequent" aria-label="Pantallas más usadas"><div class="sidebar-frequent-heading"><span>Más usadas</span>${suggested ? '<span class="sidebar-frequent-hint">Sugeridas</span>' : ''}</div><div class="sidebar-subitems">${frequent.map(entry => row(entry, 'frequent')).join('')}</div></nav>` : ''}
        `;
    }

    function togglePin(root, target) {
        const id = target.dataset.dnavPin;
        const sections = visibleSections();
        const entry = eligibleItems(sections).find(item => item.id === id);
        if (!entry || target.closest('[inert]')) return;
        const wasPinned = pinned.includes(id);
        const status = message => { root.querySelector('.sidebar-pin-status').textContent = message; };
        if (!wasPinned && pinned.length >= PIN_LIMIT) {
            status('Máximo 3 favoritas. Desfija una para añadir otra.');
            return;
        }
        pinned = wasPinned ? pinned.filter(value => value !== id) : [...pinned, id];
        let saved = true;
        try {
            const store = storage();
            if (!store) saved = false;
            else store.setItem(PIN_KEY, JSON.stringify(pinned));
        } catch (_) { saved = false; }
        const restoreFocus = doc.activeElement === target;
        root.querySelector('[data-dnav-shortcuts]').innerHTML = shortcuts(sections, activeNavItem(getState()));
        root.querySelectorAll('[data-dnav-panel] [data-dnav-pin]').forEach(button => {
            const item = eligibleItems(sections).find(entry => entry.id === button.dataset.dnavPin);
            if (!item) return;
            button.setAttribute('aria-pressed', String(pinned.includes(item.id)));
            button.setAttribute('aria-label', pinLabel(item.id, itemLabel(item)));
            button.title = pinLabel(item.id, itemLabel(item));
        });
        status(`${wasPinned ? 'Desfijada' : 'Fijada'}: ${itemLabel(entry)}.${saved ? '' : ' No se pudo guardar para la próxima sesión.'}`);
        if (restoreFocus && !target.isConnected) {
            const matching = [...root.querySelectorAll('[data-dnav-pin]')].find(button => button.dataset.dnavPin === id && !button.closest('[inert]'));
            (matching || root.querySelector('[data-dnav-section][aria-expanded="true"]'))?.focus({ preventScroll: true });
        }
    }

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
        const target = event.target.closest?.('[data-dnav-toggle],[data-dnav-section],[data-dnav-item],[data-dnav-frequent],[data-dnav-pinned],[data-dnav-pin]');
        const root = target?.closest('.app-sidebar');
        if (!root) return;
        if (target.hasAttribute('data-dnav-pin')) {
            togglePin(root, target);
        } else if (target.hasAttribute('data-dnav-toggle')) {
            setCompact(!compact);
            if (!compact && !open) open = sectionOfItem(activeNavItem(getState())) || 'asistencia';
            sync(root);
        } else if (target.hasAttribute('data-dnav-section')) {
            const section = target.dataset.dnavSection;
            if (compact) setCompact(false);
            open = section;
            sync(root);
        } else {
            const item = target.dataset.dnavItem || target.dataset.dnavFrequent || target.dataset.dnavPinned;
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
                <div class="sidebar-shortcuts"><div class="sidebar-shortcut-groups" data-dnav-shortcuts>${shortcuts(sections, active)}</div><div class="sidebar-pin-status" role="status" aria-live="polite"></div></div>
                ${sections.map(section => {
                    const expanded = !compact && open === section.id;
                    const groupBadge = section.id === 'asistencia' ? activeEmployees : section.id === 'finanzas' ? activeLoans : 0;
                    return `<nav id="desktop-nav-${section.id}" data-dnav-panel="${section.id}" class="sidebar-panel" aria-label="${escape(section.label)}" aria-hidden="${!expanded}"${expanded ? '' : ' hidden inert'}>
                        <div class="sidebar-panel-heading"><span>${escape(section.label)}</span>${badge(groupBadge)}</div>
                        <div class="sidebar-subitems">${section.items.map(entry => `<div class="sidebar-shortcut-row"><button type="button" class="sidebar-item sidebar-child${entry.id === active ? ' active' : ''}" data-dnav-item="${entry.id}" aria-label="${escape(entry.label)}" title="${escape(entry.desc)}"${entry.id === active ? ' aria-current="page"' : ''}>
                            <span class="sidebar-icon">${navIcon(entry.id)}</span><span class="sidebar-label">${escape(entry.label)}</span>${entry.id === 'loans' ? badge(activeLoans) : ''}
                        </button>${pinButton(entry)}</div>`).join('')}</div>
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
