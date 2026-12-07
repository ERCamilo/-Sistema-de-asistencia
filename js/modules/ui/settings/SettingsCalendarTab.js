/**
 * SettingsCalendarTab.js - Componente de la pestaña Calendario
 * Estilo visual: Material 3 / Android Settings sobre tokens de design.md
 */
import { escapeHTML } from '../../utils/Sanitize.js';
import { settingsIcon } from './SettingsNavigationModel.js';

export function SettingsTabCalendar(context) {
    const state = context.state;
    if (context.payrollConfigStatus && context.payrollConfigStatus !== 'ready') {
        const message = context.payrollConfigStatus === 'unavailable'
            ? `Payroll config unavailable for project "${context.payrollProjectId}"`
            : `Cargando configuración de nómina para ${context.payrollProjectId}...`;
        return `<div class="stg-panel" role="${context.payrollConfigStatus === 'unavailable' ? 'alert' : 'status'}">${escapeHTML(message)}</div>`;
    }
    const settings = context.payrollSettings || state.settings;

    return `
        <section class="stg-m3-section" aria-labelledby="stg-cal-period-title">
            <div class="stg-m3-section-title">Período y festivos</div>
            <div class="stg-panel">
                <div class="stg-header stg-cal-header">
                    <div>
                        <h3 id="stg-cal-period-title">
                            <span>${settingsIcon('calendar', { size: 20 })}</span>
                            <span>Control de Calendario y Pagos</span>
                        </h3>
                        <p>Configura tus cortes de pago y administra días festivos.</p>
                    </div>
                    <button type="button" data-settings-action="advance-pay-period" class="btn btn-primary stg-cal-advance-btn">
                        Avanzar Período
                    </button>
                </div>

                <div class="stg-cal-layout">
                    <div class="stg-cal-inputs-col">
                        <div class="stg-card">
                            <div class="stg-card-title">Ajustes de Período</div>

                            <div class="form-group" style="margin-bottom: 12px;">
                                <label class="form-label" for="settingsPeriodStart">Inicio del Período</label>
                                <input type="date" id="settingsPeriodStart"
                                       value="${settings.payPeriod?.periodStart || ''}"
                                       class="form-input"
                                       onchange="updatePayPeriod('periodStart', this.value)">
                            </div>
                            <div class="form-group" style="margin-bottom: 12px;">
                                <label class="form-label" for="settingsPeriodLength">Duración (Días)</label>
                                <input type="number" inputmode="numeric" id="settingsPeriodLength"
                                       value="${settings.payPeriod?.periodLength || 21}"
                                       min="1" max="60"
                                       class="form-input"
                                       onchange="updatePayPeriod('periodLength', this.value)">
                            </div>
                            <div class="form-group" style="margin: 0;">
                                <label class="form-label" for="settingsPayDay">Día de Pago (Opcional)</label>
                                <input type="date" id="settingsPayDay"
                                       value="${settings.payPeriod?.payDay || ''}"
                                       class="form-input"
                                       onchange="updatePayPeriod('payDay', this.value)">
                            </div>
                        </div>

                        <div class="stg-callout">
                            <strong>Sincronización Interactiva:</strong> Usa los botones del calendario para seleccionar fechas directamente de forma gráfica sin usar estos campos.
                        </div>
                        <div class="stg-cal-holiday-count">
                            Total Festivos: <strong>${settings.holidays.length}</strong>
                        </div>
                    </div>

                    <div class="stg-cal-widget-col">
                        ${SettingsHolidayCalendar(context, settings)}
                    </div>
                </div>
            </div>
        </section>

        <section class="stg-m3-section" aria-labelledby="stg-cal-hours-title">
            <div class="stg-m3-section-title">Asistencia y horas</div>
            <div class="stg-panel">
                <div class="stg-header">
                    <div>
                        <h3 id="stg-cal-hours-title">Parámetros de Asistencia y Horas</h3>
                    </div>
                </div>
                <div class="stg-cal-factors-grid">
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="regularHoursPerDay">Horas Laborales por Día</label>
                        <input type="number" inputmode="decimal" id="regularHoursPerDay" value="${settings.regularHoursPerDay}" min="1" max="24" step="any" class="form-input">
                    </div>
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="overtimeFactor">
                            Factor Extra Ordinario
                            <span class="stg-hint-badge" title="Multiplicador para horas extras normales" aria-hidden="true">i</span>
                        </label>
                        <input type="number" inputmode="decimal" id="overtimeFactor" value="${settings.overtimeFactor}" min="1" max="5" step="0.25" class="form-input">
                    </div>
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="holidayFactor">
                            Factor Feriado
                            <span class="stg-hint-badge" title="Multiplicador para calcular el pago en días festivos" aria-hidden="true">i</span>
                        </label>
                        <div class="stg-unit-input-row">
                            <input type="number" inputmode="decimal"
                                   id="holidayFactor"
                                   value="${settings.holidayFactor}"
                                   min="1"
                                   max="5"
                                   step="0.5"
                                   class="form-input">
                            <span class="stg-unit-suffix">×</span>
                        </div>
                        <div class="stg-field-hint">
                            Ejemplo: Factor 2 = doble pago, Factor 1.5 = pago y medio
                        </div>
                    </div>
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="restDayFactor">
                            Factor Día No Laborable
                            <span class="stg-hint-badge" title="Multiplicador por defecto para horas trabajadas en días fuera de horario / días libres" aria-hidden="true">i</span>
                        </label>
                        <div class="stg-unit-input-row">
                            <input type="number" inputmode="decimal"
                                   id="restDayFactor"
                                   value="${state.settings.restDayFactor ?? 1.5}"
                                   min="1"
                                   max="5"
                                   step="0.25"
                                   class="form-input">
                            <span class="stg-unit-suffix">×</span>
                        </div>
                        <div class="stg-field-hint">
                            Multiplicador base si la posición o el líder no definen uno propio
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <section class="stg-m3-section" aria-labelledby="stg-cal-payroll-title">
            <div class="stg-m3-section-title">Nómina</div>
            <div class="stg-panel" style="margin-bottom: 0;">
                <div class="stg-header">
                    <div>
                        <h3 id="stg-cal-payroll-title">
                            <span>${settingsIcon('creditCard', { size: 18 })}</span>
                            <span>Configuración de Nómina</span>
                        </h3>
                    </div>
                </div>

                <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label" for="defaultDeductionPercentage">
                        Porcentaje de Deducción por Defecto
                        <span class="stg-hint-badge" title="Este porcentaje se aplicará automáticamente al agregar deducciones" aria-hidden="true">i</span>
                    </label>
                    <div class="stg-unit-input-row">
                        <input type="number" inputmode="decimal"
                               id="defaultDeductionPercentage"
                               value="${settings.defaultDeductionPercentage ?? 2}"
                               min="0"
                               max="100"
                               step="0.5"
                               class="form-input">
                        <span class="stg-unit-suffix">%</span>
                    </div>
                    <div class="stg-field-hint">
                        Todas las nuevas deducciones usarán este porcentaje por defecto. Se puede cambiar individualmente en cada nómina.
                    </div>
                </div>
            </div>
        </section>
    `;
}

function SettingsHolidayCalendar(context, settings) {
    return context.holidayService.renderSettingsCalendar(settings);
}
