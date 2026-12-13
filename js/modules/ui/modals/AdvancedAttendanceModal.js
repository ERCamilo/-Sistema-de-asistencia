/**
 * ⚙️ AdvancedAttendanceModal.js - Detalles de Asistencia Avanzada
 * Parte de la Fase 4: Modularización y Componentización
 */

import { getActivePayrollSettings } from '../../features/payroll/ActivePayrollSettings.js';
import { state, stateManager, invalidateEmployeeStats, buildAttendanceIndex } from '../../core/AppState.js';
import { payrollService } from '../../services/index.js';
import { getDateKey, formatDateShort, isDayHoliday } from '../../utils/DateUtils.js';
import { Modal } from '../../components/Modal.js';
import { debug } from '../../utils/Debug.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { normalizeRegularHoursPerDay } from '../../utils/AttendanceHours.js';
import { entityInScope, peekEntityScope } from '../../features/projects/ProjectContext.js';
import { stampBirthProject, restoreAttendanceWrite } from '../../features/attendance/AttendanceRecordWriter.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import { safePositionColor } from '../../features/employees/PositionVisuals.js';
import { toFiniteNumber } from '../../core/AppState.js';

import { captureAttendanceUndo, restoreAttendanceSnapshot, snapshotAttendance } from '../../features/attendance/AttendanceUndoContext.js';
import { UndoManager } from '../../utils/UndoManager.js';

/**
 * ⚙️ CLASE: AdvancedAttendanceModal
 */
export class AdvancedAttendanceModal {
    static open(empId, forceMultiPosition = false) {
        let emp = state.selectedEmployee;
        
        // Si se pasa un empId, buscarlo en el estado
        if (empId) {
            emp = state.employees.find(e => e.id === empId);
            state.selectedEmployee = emp; // Mantener sincronía de estado
        }

        if (!emp) return;

        const dateKey = getDateKey(state.selectedDate);
        const key = `${emp.id}-${dateKey}`;
        const attendanceScope = peekEntityScope();
        const stored = state.attendance[key];
        const att = stored && entityInScope(stored, attendanceScope) ? { ...stored } : {};
        if (forceMultiPosition && !att.positionHours?.length) att.present = true;
        const isCurrent = captureAttendanceUndo(state, [{ key, employeeId: emp.id }]);
        const canSave = () => isCurrent() && entityInScope(emp, peekEntityScope())
            && sameModalWorksite(attendanceScope, peekEntityScope());

        const modal = new Modal({
            title: '⚙️ Detalles de Asistencia',
            subtitle: emp.name,
            content: this.renderContent(emp, att),
            variant: 'drawer',
            position: 'right',
            closable: true,
            backdrop: true,
            buttons: [
                {
                    text: 'Cancelar',
                    class: 'btn-secondary',
                    onClick: function() { this.close(); }
                },
                {
                    text: '💾 Guardar Cambios',
                    class: 'btn-primary',
                    style: 'background: linear-gradient(135deg, #06b6d4, #10b981); color: white; border: none;',
                    onClick: function() { 
                        if (!canSave()) {
                            globalThis.showNotification?.('La asistencia cambió. Abre de nuevo el formulario.', 'warning');
                            return;
                        }
                        if (saveAdvancedAttendance({ emp, dateKey, attendanceScope, form: this.element })) {
                            this.close();
                        }
                    }
                }
            ]
        });

        modal.open();
        
        // Inicializar listeners si es necesario
        this.initListeners(emp);
    }

    static renderContent(emp, att) {
        const selP = att.selectedPosition || emp.positions?.[0] || null;
        const hasMultiplePositions = emp.positions && emp.positions.length > 1;
        
        // Asegurar valores por defecto
        const hoursWorked = att.hoursWorked !== undefined
            ? toFiniteNumber(att.hoursWorked)
            : normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
        const overtimeHours = toFiniteNumber(att.overtimeHours);
        const isHoliday = att.isHoliday || false;
        const notes = att.notes || '';

        // Inicializar positionHours si está vacío
        let positionHours = att.positionHours || [];
        if (positionHours.length === 0) {
            if (att.present && att.selectedPosition && hoursWorked > 0) {
                positionHours = emp.positions.map(pid => ({
                    positionId: pid,
                    hours: pid === att.selectedPosition ? hoursWorked : 0,
                    overtimeHours: pid === att.selectedPosition ? overtimeHours : 0
                }));
            } else {
                positionHours = emp.positions.map(pid => ({
                    positionId: pid,
                    hours: 0,
                    overtimeHours: 0
                }));
            }
        }

        const totalFractionated = positionHours.reduce((sum, ph) => sum + toFiniteNumber(ph.hours), 0);

        return `
            <div class="modal-info" style="margin-bottom: 20px;">
                <div class="info-row" style="display: flex; justify-content: space-between;">
                    <span class="info-label" style="color: #64748b; font-size: 0.85rem;">Fecha:</span>
                    <span class="info-value" style="color: #f1f5f9; font-weight: 600;">${escapeHTML(formatDateShort(state.selectedDate))}</span>
                </div>
            </div>
            
            <form id="advancedAttendanceForm">
                ${this.renderMultiPositionFields(emp, positionHours, totalFractionated)}
                
                
                <div class="form-group" style="margin-top: 16px;">
                    <label class="form-label" style="display: block; margin-bottom: 8px; color: #94a3b8; font-size: 0.85rem;">📝 Notas</label>
                    <textarea id="notes" class="form-textarea" placeholder="Observaciones adicionales..." style="width: 100%; background: #0f172a; border: 1px solid #334155; border-radius: 8px; color: #f1f5f9; padding: 10px; min-height: 80px;">${escapeHTML(notes)}</textarea>
                </div>
            </form>
        `;
    }

    static renderMultiPositionFields(emp, positionHours, totalFractionated) {
        return `
            <div style="margin-top: 16px;">
                <div style="font-size: 0.875rem; color: #94a3b8; font-weight: 600; margin-bottom: 12px;">
                    Distribución de Horas por Posición:
                </div>
                
                ${emp.positions.map(pid => {
                    const position = state.positions.find(p => p.id === pid);
                    const positionSalary = position?.salaryConfig?.amount ?? position?.baseSalary ?? 0;
                    const config = position?.salaryConfig || { amount: positionSalary, period: 'month', workDays: [] };
                    const display = payrollService.formatSalaryDisplay(config);
                    const ph = positionHours.find(p => p.positionId === pid) || { hours: 0, overtimeHours: 0 };
                    const safePid = escapeAttr(pid);
                    const safeHours = toFiniteNumber(ph.hours);
                    const safeOvertime = toFiniteNumber(ph.overtimeHours);

                    return `
                        <div style="background: #1e293b; padding: 12px; border-radius: 8px; margin-bottom: 12px; border: 1px solid #334155;">
                            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px;">
                                <span style="width: 12px; height: 12px; border-radius: 50%; background: ${safePositionColor(position?.color, '#06b6d4')};"></span>
                                <span style="font-weight: 600; color: #f1f5f9; font-size: 0.9rem;">${escapeHTML(position?.name || '')}</span>
                                <span style="margin-left: auto; font-size: 0.75rem; color: #64748b;">${escapeHTML(display?.full || '')}</span>
                            </div>
                            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                                <div>
                                    <label style="font-size: 0.75rem; color: #64748b; display: block; margin-bottom: 4px;">Horas:</label>
                                    <input type="number" inputmode="decimal" 
                                           id="posHours_${safePid}" 
                                           class="form-input pos-hour-input" 
                                           min="0" 
                                           max="24" 
                                           step="0.5" 
                                           value="${safeHours}"
                                           style="width: 100%; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; padding: 6px 8px; font-size: 0.875rem;">
                                </div>
                                <div>
                                    <label style="font-size: 0.75rem; color: #64748b; display: block; margin-bottom: 4px;">Extras:</label>
                                    <input type="number" inputmode="decimal" 
                                           id="posOvertime_${safePid}" 
                                           class="form-input" 
                                           min="0" 
                                           max="12" 
                                           step="0.5" 
                                           value="${safeOvertime}"
                                           style="width: 100%; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; padding: 6px 8px; font-size: 0.875rem;">
                                </div>
                            </div>
                        </div>
                    `;
                }).join('')}
                
                <div style="background: linear-gradient(135deg, #1e293b, #334155); padding: 12px; border-radius: 8px; border: 1px solid #06b6d4; text-align: center;">
                    <div style="font-size: 0.75rem; color: #64748b; margin-bottom: 4px;">Total de Horas:</div>
                    <div id="totalHoursDisplay" style="font-size: 1.5rem; font-weight: 700; color: #10b981;">
                        ${toFiniteNumber(totalFractionated).toFixed(1)}h
                    </div>
                </div>
            </div>
        `;
    }

    static initListeners(emp) {
        // Delegación sin handler onchange inline (REQ-R1C-01)
        window.updateAdvancedTotalHours = () => {
            let total = 0;
            emp.positions.forEach(pid => {
                const input = document.getElementById(`posHours_${pid}`);
                if (input) total += toFiniteNumber(input.value);
            });
            const display = document.getElementById('totalHoursDisplay');
            if (display) display.textContent = `${total.toFixed(1)}h`;
        };
        const form = document.getElementById('advancedAttendanceForm');
        if (form) {
            form.addEventListener('change', (e) => {
                if (e.target.closest('.pos-hour-input')) window.updateAdvancedTotalHours();
            });
        }
    }
}

/**
 * 💾 Función para guardar los detalles (Mantenida para compatibilidad interna)
 */
function sameModalWorksite(before, after) {
    return before.enabled === after.enabled && before.projectId === after.projectId
        && before.defaultProjectId === after.defaultProjectId;
}

function readPositionHours(emp, form) {
    const fields = new Map(Array.from(form.querySelectorAll('input[id]'), field => [field.id, field.value]));
    const input = id => toFiniteNumber(fields.get(id));
    return emp.positions.flatMap(positionId => {
        const hours = input('posHours_' + positionId);
        const overtimeHours = input('posOvertime_' + positionId);
        return hours > 0 || overtimeHours > 0 ? [{ positionId, hours, overtimeHours }] : [];
    });
}

export function saveAdvancedAttendance({
    emp = state.selectedEmployee,
    dateKey = getDateKey(state.selectedDate),
    attendanceScope = peekEntityScope(),
    form = document
} = {}) {
    if (!emp) return false;
    const key = `${emp.id}-${dateKey}`;
    const previous = snapshotAttendance(state.attendance[key]);
    if (previous && !entityInScope(previous, attendanceScope)) {
        globalThis.showNotification?.('La asistencia pertenece a otra obra.', 'warning');
        return false;
    }

    const positionHours = readPositionHours(emp, form);
    const hoursWorked = positionHours.reduce((total, row) => total + row.hours, 0);
    const overtimeHours = positionHours.reduce((total, row) => total + row.overtimeHours, 0);
    const now = Date.now();
    const next = {
        employeeId: emp.id, date: dateKey, present: hoursWorked > 0 || overtimeHours > 0,
        hoursWorked, overtimeHours, positionHours, multiPosition: positionHours.length > 1,
        isHoliday: isDayHoliday(dateKey, getActivePayrollSettings(state).holidays),
        notes: form.querySelector('#notes')?.value || '',
        selectedPosition: positionHours[0]?.positionId ?? emp.positions[0] ?? null,
        updatedAt: now, lastAccessed: now
    };
    const attendanceRecord = previous
        ? restoreAttendanceWrite({ ...next, projectId: previous.projectId }, attendanceScope, now)
        : stampBirthProject(next);
    const saveOptions = { dateKey, attendanceScope };
    stateManager.batchSetState(() => {
        state.attendance[key] = attendanceRecord;
        invalidateEmployeeStats(emp.id);
        buildAttendanceIndex(dateKey);
    });
    UndoManager.push(previous, `Detalles de ${emp.name}`, () => {
        stateManager.batchSetState(() => {
            state.attendance[key] = restoreAttendanceSnapshot(previous, state.attendance[key], attendanceScope);
            invalidateEmployeeStats(emp.id);
            buildAttendanceIndex(dateKey);
        });
    }, { saveOptions, isCurrent: captureAttendanceUndo(state, [{ key, employeeId: emp.id }]) });

    saveApplicationData({ ...saveOptions, announce: 'Detalles guardados' });
    return true;
}
