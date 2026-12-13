/**
 * 👤 EmployeeFloatingCard.js - Componente de Interfaz de Usuario
 * Renderiza la tarjeta flotante con estadísticas y calendario.
 */

import { state, toFiniteNumber } from '../../core/AppState.js';
import { eventBus } from '../../core/Events.js';
import { getDateKey } from '../../utils/DateUtils.js';
import { CalendarView } from './CalendarView.js';
import { EmployeeAvatar, hydrateEmployeeAvatars } from './EmployeeAvatar.js';
import {
    EmployeePhotoAcquisitionUI,
    registerEmployeePhotoAcquisitionEvents
} from './EmployeePhotoAcquisition.js';
import { registerEmployeePhotoViewerEvents } from './EmployeePhotoViewer.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js'; // REQ-R1B-05

// ============================================
// 🎯 EVENT DELEGATION (data-fc-action)
// ============================================
const _FC_ACTION_MAP = {
    'open-employee-loans': (id) => window.openAttendanceEmployeeLoans?.(id),
    'open-employee-profile': (id) => window.openEmployeeProfile?.(id),
    'close-floating-card': () => window.closeFloatingCard?.(),
    'toggle-position': (_, el) => window.togglePosition?.(el.dataset.posId, el.dataset.empId),
    'stop-propagation': (_, _el, e) => { e?.stopPropagation(); }
};

function _handleFcClick(e) {
    const target = e.target.closest('[data-fc-action]');
    if (!target) return;
    const action = target.dataset.fcAction;
    if (!Object.hasOwn(_FC_ACTION_MAP, action)) return;
    const handler = _FC_ACTION_MAP[action];
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    handler(arg, target, e);
}

let _fcDelegationAttached = false;
if (!_fcDelegationAttached) {
    document.addEventListener('click', _handleFcClick);
    _fcDelegationAttached = true;
}

eventBus.on('render:complete', () => {
    void hydrateEmployeeAvatars(document);
});
registerEmployeePhotoAcquisitionEvents(document);
registerEmployeePhotoViewerEvents(document);

export class EmployeeFloatingCard {
    constructor(statsService) {
        this.statsService = statsService;
    }

    /**
     * Renderiza el HTML de la tarjeta flotante.
     * @returns {string} HTML Template.
     */
    render() {
        if (!state.showFloatingCard || !state.floatingCardEmployee) return '';

        const data = this.statsService.getFloatingCardSummary(state.floatingCardEmployee.id);
        if (!data) return '';

        const { employee: emp, stats } = data;
        const { h7, hw, hm, hp, gross } = stats;
        const grossHTML = Number.isFinite(gross) ? `
            <div class="earnings-highlight">
                <div class="earnings-label">💰 Ganancias Brutas del Periodo</div>
                <div class="earnings-value">$${gross.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>` : '';

        const calendarHTML = CalendarView({
            employee: emp,
            month: state.floatingCardMonth,
            navAction: 'changeFloatingMonth',
            showLegend: false
        });

        // 🟢 NUEVO: Caching de botones o estilos para mayor limpieza
        const btnPerfilHTML = `
            <div class="floating-card-actions">
                <button class="floating-card-loans" type="button" data-fc-action="open-employee-loans" data-id="${escapeAttr(emp.id)}">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18m-6 5h6"/></svg>
                    Préstamos
                </button>
                <button type="button" data-fc-action="open-employee-profile" data-id="${escapeAttr(emp.id)}"
                        style="width: 100%; padding: 12px; background: linear-gradient(135deg, #06b6d4, #10b981); border: none; border-radius: 8px; color: #000; font-weight: 700; cursor: pointer; font-size: 0.875rem; transition: all 0.2s;">
                    👤 Ver Perfil Completo
                </button>
            </div>`;

        const notesHTML = emp.notes && emp.notes.trim() ? `
            <div style="padding: 12px 16px; border-top: 1px solid #1e293b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: rgba(15, 23, 42, 0.5);" 
                 title="${escapeAttr(emp.notes)}">
                <div style="color: #94a3b8; font-size: 0.8rem; display: flex; align-items: center; gap: 8px;">
                    <span>📝</span>
                    <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHTML(emp.notes)}</span>
                </div>
            </div>` : '';

        return `
            <div class="overlay" data-fc-action="close-floating-card"></div>
            <div class="floating-card" data-fc-action="stop-propagation">
                <div class="floating-card-header">
                    <div class="floating-card-identity">
                        ${EmployeePhotoAcquisitionUI(emp, {
                            avatarHtml: EmployeeAvatar(emp, { variant: 'compact' })
                        })}
                        <div class="floating-card-heading">
                        <div class="floating-card-title">${escapeHTML(emp.name)}</div>
                        ${(() => {
                            if (!emp.positions || emp.positions.length <= 1) return '';
                            
                            const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
                            const att = state.attendance[key];
                            if (!att || !att.present) return '';

                            return `
                                <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px;">
                                    ${emp.positions.map(pid => {
                                        const pos = state.positions.find(p => p.id === pid);
                                        if (!pos) return '';
                                        const isActive = att.selectedPosition === pid || (!att.selectedPosition && emp.positions[0] === pid);
                                        return `
                                            <span role="button" tabindex="0" data-fc-action="toggle-position" data-pos-id="${escapeAttr(pid)}" data-emp-id="${escapeAttr(emp.id)}"
                                                  style="font-size: 0.7rem; padding: 2px 8px; border-radius: 12px; cursor: pointer; border: 1px solid ${isActive ? '#ec4899' : '#334155'}; 
                                                         background: ${isActive ? 'rgba(236, 72, 153, 0.2)' : 'transparent'}; 
                                                         color: ${isActive ? '#f472b6' : '#94a3b8'}; transition: all 0.2s;">
                                                ${escapeHTML(pos.name)}
                                            </span>
                                        `;
                                    }).join('')}
                                </div>
                            `;
                        })()}
                        </div>
                    </div>
                    <button class="floating-card-close" type="button" data-fc-action="close-floating-card" aria-label="Cerrar">✕</button>
                </div>
                
                <div class="stats-compact-grid">
                    <div class="stat-mini">
                        <div class="stat-mini-label">7 Días</div>
                        <div class="stat-mini-value">${toFiniteNumber(h7)}h</div>
                    </div>
                    <div class="stat-mini">
                        <div class="stat-mini-label">Semana</div>
                        <div class="stat-mini-value">${toFiniteNumber(hw)}h</div>
                    </div>
                    <div class="stat-mini">
                        <div class="stat-mini-label">Mes</div>
                        <div class="stat-mini-value">${toFiniteNumber(hm)}h</div>
                    </div>
                    <div class="stat-mini">
                        <div class="stat-mini-label">Periodo</div>
                        <div class="stat-mini-value">${toFiniteNumber(hp)}h</div>
                    </div>
                </div>

                ${grossHTML}

                ${calendarHTML}
                ${notesHTML}
                ${btnPerfilHTML}
            </div>`;
    }

    /**
     * Handlers Estáticos (puentes al estado)
     */
    static open(empId) {
        const emp = state.employees.find(e => e.id === empId);
        if (!emp) return;
        state.showFloatingCard = true;
        state.floatingCardEmployee = emp;
        state.floatingCardMonth = new Date();
        if (window.render) window.render();
    }

    static close() {
        state.showFloatingCard = false;
        state.floatingCardEmployee = null;
        if (window.render) window.render();
    }

    static changeMonth(delta) {
        const m = new Date(state.floatingCardMonth);
        m.setMonth(m.getMonth() + delta);
        state.floatingCardMonth = m;
        if (window.render) window.render();
    }
}
