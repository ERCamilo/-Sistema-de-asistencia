// Marcado de resultados de la búsqueda de Ajustes. Extraído de SettingsUI.js.
import { escapeHTML } from '../../utils/Sanitize.js';
import { searchSettings, settingsIcon } from './SettingsNavigationModel.js';

export function searchResultsMarkup(query, { developerMode = false, signedIn = false } = {}) {
    const results = searchSettings(query, { developerMode, signedIn });
    if (!results.length) {
        return `
            <div class="stg-search-empty" role="status">
                No se encontraron ajustes para «${escapeHTML(query.trim())}».
            </div>
        `;
    }
    return `
        <div class="stg-m3-section-title">Resultados (${results.length})</div>
        <div class="stg-m3-group">
            ${results.map(item => `
                <button type="button"
                        class="stg-m3-row stg-search-result-row"
                        data-settings-action="jump-settings-result"
                        data-tab="${item.tab}"
                        data-section="${item.section || ''}"
                        data-focus-id="${item.focusId || ''}"
                        data-target-action="${item.action || ''}">
                    <span class="stg-m3-icon is-cyan">${settingsIcon(item.icon, { size: 20 })}</span>
                    <span class="stg-m3-copy">
                        <strong>${escapeHTML(item.title)}</strong>
                        <small>${escapeHTML(item.category)} · ${escapeHTML(item.subtitle)}</small>
                    </span>
                    <span class="stg-m3-chevron">${settingsIcon('chevronRight', { size: 18 })}</span>
                </button>
            `).join('')}
        </div>
    `;
}
