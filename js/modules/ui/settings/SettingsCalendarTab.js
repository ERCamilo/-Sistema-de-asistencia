import './SettingsDomActions.js';
/**
 * SettingsCalendarTab.js - Componente de la pestaña Calendario
 * Estilo visual: SyncCenter (stg-* classes)
 */
export function SettingsTabCalendar(context) {
    const state = context.state;
    if (context.payrollConfigStatus && context.payrollConfigStatus !== 'ready') {
        const message = context.payrollConfigStatus === 'unavailable'
            ? `Payroll config unavailable for project "${context.payrollProjectId}"`
            : `Cargando configuración de nómina para ${context.payrollProjectId}...`;
        return `<div class="stg-panel" role="${context.payrollConfigStatus === 'unavailable' ? 'alert' : 'status'}">${message}</div>`;
    }
    const settings = context.payrollSettings || state.settings;
    const icons = context.icons;
    return (renderSettingsPayCalendar(icons, settings) +
        renderSettingsPayCalendarHelp(settings, context) +
        renderSettingsPayrollFactors(state, icons) +
        renderSettingsDeductionPercentage(settings));
}

function renderSettingsPayCalendar(icons, settings) {
    return `
                <!-- Panel Integrado de Calendario y Fechas -->
                <div class="stg-panel">
                    <!-- Cabecera Integrada -->
                    <div class="stg-header" style="padding-bottom: 16px; border-bottom: 1px solid var(--stg-border-card); margin-bottom: 20px;">
                        <div>
                            <h3>
                                <span>${icons.get('calendar', { size: 20 })}</span>
                                <span>Control de Calendario y Pagos</span>
                            </h3>
                            <p>Configura tus cortes de pago y administra días festivos.</p>
                        </div>
                        <button type="button" data-settings-action="advance-pay-period" class="btn btn-primary" style="font-size: 0.85rem; padding: 8px 16px; display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                            Avanzar Período
                        </button>
                    </div>
                    
                    <div style="display: flex; gap: 24px; flex-wrap: wrap;">
                        <!-- Columna Izquierda: Entradas de Configuración -->
                        <div style="flex: 1 1 250px; min-width: 0; display: flex; flex-direction: column; gap: 16px;">
                            <div class="stg-card">
                                <div class="stg-card-title">Ajustes de Período</div>
                                
                                <div class="form-group" style="margin-bottom: 12px;">
                                    <label class="form-label" for="settingsPeriodStart" style="font-size: 0.8rem;">Inicio del Período</label>
                                    <input type="date" id="settingsPeriodStart"
                                           value="${settings.payPeriod?.periodStart || ''}"${' '}
                                           class="form-input"
                                           data-ui-change="updatePayPeriod" data-ui-arg="periodStart">
                                </div>
                                <div class="form-group" style="margin-bottom: 12px;">
                                    <label class="form-label" for="settingsPeriodLength" style="font-size: 0.8rem;">Duración (Días)</label>
                                    <input type="number" inputmode="numeric" id="settingsPeriodLength"
                                           value="${settings.payPeriod?.periodLength || 21}"${' '}
                                           min="1" max="60"
                                           class="form-input"
                                           data-ui-change="updatePayPeriod" data-ui-arg="periodLength">
                                </div>
                                <div class="form-group" style="margin: 0;">
                                    <label class="form-label" for="settingsPayDay" style="font-size: 0.8rem;">Día de Pago (Opcional)</label>
                                    <input type="date" id="settingsPayDay"
                                           value="${settings.payPeriod?.payDay || ''}"${' '}
                                           class="form-input"
                                           data-ui-change="updatePayPeriod" data-ui-arg="payDay">
                                </div>
                            </div>
                            
`;
}

function renderSettingsPayCalendarHelp(settings, context) {
    return `                            <div class="stg-callout">
                                <strong>Sincronización Interactiva:</strong> Usa los botones del calendario a la derecha para seleccionar fechas directamente de forma gráfica sin usar estos campos.
                            </div>
                            <div style="margin-top: auto; font-size: 0.75rem; color: var(--stg-text-secondary); text-align: center; background: var(--stg-card-bg); padding: 8px; border-radius: 6px;">
                                 Total Festivos: <strong style="color: #f59e0b;">${settings.holidays.length}</strong>
                            </div>
                        </div>

                        <!-- Columna Derecha: Calendario Visual Interactivo -->
                        <div style="flex: 2 1 320px; min-width: 0;">
                            ${SettingsHolidayCalendar(context, settings)}
                        </div>
                    </div>
                </div>

                <!-- Parámetros de Asistencia -->
                <div class="stg-panel" style="margin-top: 16px;">
                    <div class="stg-header">
                        <div>
                            <h3>Parámetros de Asistencia y Horas</h3>
                        </div>
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px;">
                        <div class="form-group">
                            <label class="form-label" for="regularHoursPerDay">Horas Laborales por Día</label>
                            <input type="number" inputmode="decimal" id="regularHoursPerDay" value="${settings.regularHoursPerDay}" min="1" max="24" step="any" class="form-input">
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="overtimeFactor" style="display: flex; align-items: center; gap: 8px;">
                                Factor Extra Ordinario
                                <span style="background: #334155; color: #94a3b8; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem; cursor: help;" 
                                      title="Multiplicador para horas extras normales">i</span>
                            </label>
                            <input type="number" inputmode="decimal" id="overtimeFactor" value="${settings.overtimeFactor}" min="1" max="5" step="0.25" class="form-input">
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="holidayFactor" style="display: flex; align-items: center; gap: 8px;">
                                Factor Feriado
                                <span style="background: #334155; color: #94a3b8; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem; cursor: help;" 
                                      title="Multiplicador para calcular el pago en días festivos">i</span>
                            </label>
                            <div style="display: flex; align-items: center; gap: 12px;">
                                <input type="number" inputmode="decimal" 
                                       id="holidayFactor" 
                                       value="${settings.holidayFactor}"${' '}
                                       min="1" 
                                       max="5" 
                                       step="0.5"
                                       class="form-input"
                                       style="flex: 1;">
                                <span style="color: #94a3b8; font-size: 0.875rem;">×</span>
                            </div>
`;
}

function renderSettingsPayrollFactors(state, icons) {
    return `                            <div style="font-size: 0.73rem; color: var(--stg-text-secondary); margin-top: 8px;">
                                Ejemplo: Factor 2 = doble pago, Factor 1.5 = pago y medio
                            </div>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="restDayFactor" style="display: flex; align-items: center; gap: 8px;">
                                Factor Día No Laborable
                                <span style="background: #334155; color: #94a3b8; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem; cursor: help;" 
                                      title="Multiplicador por defecto para horas trabajadas en días fuera de horario / días libres">i</span>
                            </label>
                            <div style="display: flex; align-items: center; gap: 12px;">
                                <input type="number" inputmode="decimal" 
                                       id="restDayFactor" 
                                       value="${state.settings.restDayFactor ?? 1.5}"
                                       min="1" 
                                       max="5" 
                                       step="0.25"
                                       class="form-input"
                                       style="flex: 1;">
                                <span style="color: #94a3b8; font-size: 0.875rem;">×</span>
                            </div>
                            <div style="font-size: 0.73rem; color: var(--stg-text-secondary); margin-top: 8px;">
                                Multiplicador base si la posición o el líder no definen uno propio
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Configuración de Nómina -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>
                                <span>${icons.get('dollar', { size: 18 }) || icons.get('payroll', { size: 18 })}</span>
                                <span>Configuración de Nómina</span>
                            </h3>
                        </div>
                    </div>

                    <!-- Porcentaje de deducción por defecto -->
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="defaultDeductionPercentage" style="display: flex; align-items: center; gap: 8px;">
                            Porcentaje de Deducción por Defecto
                            <span style="background: #334155; color: #94a3b8; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem; cursor: help;" 
                                  title="Este porcentaje se aplicará automáticamente al agregar deducciones">i</span>
                        </label>
                        <div style="display: flex; align-items: center; gap: 12px;">
`;
}

function renderSettingsDeductionPercentage(settings) {
    return `                            <input type="number" inputmode="decimal"
                                   id="defaultDeductionPercentage" 
                                       value="${settings.defaultDeductionPercentage ?? 2}"${' '}
                                   min="0" 
                                   max="100"
                                   step="0.5"
                                   class="form-input"
                                   style="flex: 1;">
                            <span style="color: #94a3b8; font-size: 0.875rem;">%</span>
                        </div>
                        <div style="font-size: 0.73rem; color: var(--stg-text-secondary); margin-top: 8px;">
                            Todas las nuevas deducciones usarán este porcentaje por defecto. Se puede cambiar individualmente en cada nómina.
                        </div>
                    </div>
                </div>
            `;
}

function SettingsHolidayCalendar(context, settings) {
    return context.holidayService.renderSettingsCalendar(settings);
}
