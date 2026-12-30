import { state, stateManager } from '../modules/core/AppState.js';
import { renderBottomNav, _resetBottomNavState } from '../modules/ui/navigation/BottomNav.js';
import { SettingsTestsTab } from '../modules/ui/settings/SettingsTestsTab.js';
import { SidebarNavigation } from '../modules/ui/navigation/SidebarNav.js';
import { unsafeHtml } from '../modules/utils/SafeHtml.js';

function draw(markup) {
    const documentFragment = document.createRange().createContextualFragment(String(unsafeHtml(markup, 'Salida de render en fixture')));
    document.body.replaceChildren(documentFragment);
}

describe('Run 5: retiro de navegación clásica', () => {
    beforeEach(() => _resetBottomNavState());

    test('una configuración importada conserva preferencias vigentes y descarta selectores obsoletos', () => {
        const original = state.settings;
        const imported = {
            legacyNavigation: true, newBottomNav: false,
            companyName: 'Obra de prueba', navStyle: 'twotap', navCenterMode: 'plus'
        };
        try {
            stateManager.batchSetState(() => { Object.assign(state, { settings: imported }); });
            expect({ ...state.settings }).toEqual({
                companyName: 'Obra de prueba', navStyle: 'twotap', navCenterMode: 'plus'
            });
            expect(imported.legacyNavigation).toBe(true);
            draw(renderBottomNav({ activeTab: 'attendance', settings: state.settings }));
            expect(document.querySelectorAll('[data-bnav-section]')).toHaveLength(4);
            expect(document.querySelector('[data-bnav-center]')).not.toBeNull();
        } finally {
            stateManager.batchSetState(() => { Object.assign(state, { settings: original }); });
        }
    });

    test('los ajustes mantienen las opciones de la barra actual', () => {
        draw(SettingsTestsTab({ state: { settings: { navStyle: 'twotap', navCenterMode: 'plus' } } }));
        expect(document.getElementById('newBottomNav')).toBeNull();
        expect(document.querySelector('input[name="navStyle"]:checked').value).toBe('twotap');
        expect(document.querySelector('input[name="navCenterMode"]:checked').value).toBe('plus');
    });

    test('los submenús exponen expansión, destino y foco conforme a su visibilidad', () => {
        draw(SidebarNavigation({ activeTab: 'employees', employees: [] }, null));
        for (const [action, isOpen] of [['toggleSidebarPersonal', true], ['toggleSidebarFinancial', false]]) {
            const button = document.querySelector('[data-app-fn="' + action + '"]');
            expect(button.getAttribute('aria-expanded')).toBe(String(isOpen));
            const submenu = document.getElementById(button.getAttribute('aria-controls'));
            expect(submenu.hasAttribute('inert')).toBe(!isOpen);
            expect(button.querySelector('svg')).not.toBeNull();
        }
    });
});
