import { stageSaAudit } from '../../features/audit/SaMutationAudit.js';
import { prepareEmployeePositionAssignments, assignmentConfigurationChanged, changedAssignmentPositions } from '../../features/employees/EmployeePositionAssignments.js';
import { askLeaderChangeStart, leaderChangeDateRange } from '../../features/employees/LeaderChangeDateDialog.js';
import { countLeaderChangeDays, planEmployeeLeaderChange, leaderChangeEffectiveAt } from '../../features/employees/LeaderChangeFromDate.js';
import { VoiceNameEntry } from '../../features/voice/VoiceNameEntry.js';
import { NfcEmployeeEntry } from '../../features/nfc/NfcViews.js';
import { getActivePayrollSettings } from '../../features/payroll/ActivePayrollSettings.js';
import { Modal } from '../../components/Modal.js';
import { getState, context } from '../../features/employees/EmployeesUI.js';
import { positionsChanged } from '../../features/employees/Employee.js';
import icons from '../../ui/IconSystem.js';
import { swapEmployeeNumbers } from '../../services/PersistenceService.js';
import { mergeDuplicateEmployees, purgeMergedEmployeesFromLocalStore } from '../../features/employees/EmployeeDuplicateService.js';
import { EmployeeEditorDraft, readEmployeeForm } from '../../features/employees/EmployeeEditorDraft.js';
import { eventBus } from '../../core/Events.js';
import { notifyPayRateChange, payRateChanged } from '../../features/payroll/PayRateChangeNotice.js';
import { collectPositionDays, reassignPositionDays } from '../../services/AttendancePositionAudit.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import { stateManager, buildAttendanceIndex, toFiniteNumber } from '../../core/AppState.js';
import { normalizeRegularHoursPerDay } from '../../utils/AttendanceHours.js';
import { peekEntityScope, entityInScope } from '../../features/projects/ProjectContext.js';
import { sameEmployeeNumber } from '../../features/employees/EmployeeNumberIdentity.js';
import {
    attachEmployeePositionEditor,
    renderEmployeePositionEditor
} from '../../features/employees/EmployeePositionEditor.js';
import { EmployeeAvatar, hydrateEmployeeAvatars } from '../components/EmployeeAvatar.js';

const inlineDrafts = new WeakMap();

export class EmployeeModal {
    static inlineDraftEmployeeId(host) {
        const draft = host && inlineDrafts.get(host);
        return draft && EmployeeModal.preserveInlineDraft(host, draft.employeeId) ? draft.employeeId : null;
    }

    static preserveInlineDraft(host, employeeId) {
        const draft = host && inlineDrafts.get(host);
        return !!(draft && draft.root.isConnected && draft.inScope()
            && (draft.employeeId === employeeId || draft.employeeKey === employeeId) && draft.isDirty());
    }

    static open(employeeId = null, options = {}) {
        const state = getState();
        const emp = employeeId ? (state.employees.find(e => e.id === employeeId) || state.employees.find(e => e.key === employeeId)) : null;
        const isEdit = !!emp;
        const mainTitle = isEdit ? 'Editar Empleado' : 'Nuevo Empleado';
        const subtitle = isEdit ? emp.name : null;

        // Lógica de número sugerido (F1.4: sólo empleados del proyecto activo)
        const scope = peekEntityScope();
        const suggestedNumber = isEdit ? emp.number : (() => {
            const maxNum = Math.max(0, ...state.employees
                .filter(e => entityInScope(e, scope))
                .map(e => parseInt(e.number) || 0));
            return String(maxNum + 1).padStart(3, '0');
        })();

        let showOptionalFields = !!(emp?.phone || emp?.email || emp?.notes);

        const hireDateValue = emp?.hireDate || new Date().toISOString().split('T')[0];
        const regularHours = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);

        const contentHTML = `
            <div style="max-height: 70vh; overflow-y: auto; padding-right: 8px;" id="employee-modal-form">
                ${isEdit ? `
                    <div class="employee-editor-avatar">
                        ${EmployeeAvatar(emp)}
                        <div>
                            <strong>${escapeHTML(emp.name || 'Empleado')}</strong>
                            <span>Foto del empleado</span>
                            <div class="employee-editor-photo-actions"
                                 data-employee-photo-editor-actions data-employee-id="${escapeAttr(emp.id)}">
                                <button type="button" data-employee-photo-action="change"
                                        data-employee-id="${escapeAttr(emp.id)}"
                                        data-employee-name="${escapeAttr(emp.name || 'Empleado')}">Agregar foto</button>
                                <button type="button" data-employee-photo-action="adjust" hidden disabled
                                        aria-disabled="true"
                                        title="El ajuste de recorte todavía no está disponible">Ajustar</button>
                                <button type="button" data-employee-photo-action="delete" hidden
                                        data-employee-id="${escapeAttr(emp.id)}"
                                        data-employee-name="${escapeAttr(emp.name || 'Empleado')}">Eliminar</button>
                            </div>
                        </div>
                    </div>
                ` : ''}
                <div class="form-group">
                    <label class="form-label" style="display: flex; align-items: center; justify-content: space-between;">
                        <span>🔢 Número de Empleado</span>
                        ${!isEdit ? `<span id="auto-gen-badge" style="background: rgba(16, 185, 129, 0.1); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.2); padding: 2px 8px; border-radius: 99px; font-size: 0.65rem; font-weight: 700; animation: pulse 2s infinite;">✨ GENERADO AUTOMÁTICAMENTE</span>` : ''}
                    </label>
                    <input type="text" id="empNumber" class="form-input" 
                           value="${escapeAttr(suggestedNumber)}"
                           placeholder="001" 
                           required 
                           pattern="[0-9A-Za-z\\-]+"
                           maxlength="10"
                           style="${!isEdit ? 'border-color: rgba(16, 185, 129, 0.5); background: rgba(16, 185, 129, 0.05); color: #10b981; font-weight: 700;' : ''}">
                </div>
                
                <div class="form-group">
                    <label class="form-label">📝 Nombre Completo *</label>
                    <input type="text" id="empName" class="form-input" value="${escapeAttr(emp?.name || '')}" placeholder="Ej: Miguel Rodríguez" required>
                </div>
                
                <div class="form-group">
                    <label class="form-label">📅 Fecha de Contratación</label>
                    <input type="date" id="empHireDate" class="form-input" value="${escapeAttr(hireDateValue)}">
                </div>
                
                ${VoiceNameEntry(emp, state.settings?.voiceMvpEnabled === true)}
                ${NfcEmployeeEntry(emp)}
                ${renderEmployeePositionEditor(state, emp, regularHours)}
                
                <!-- Botón para expandir campos opcionales -->
                <div style="margin: 20px 0;">
                    <button type="button" id="toggleOptionalBtn"
                            style="width: 100%; padding: 12px; background: rgba(30, 41, 59, 0.5); border: 1px dashed #334155; border-radius: 10px; color: #94a3b8; cursor: pointer; font-size: 0.8rem; font-weight: 600; transition: all 0.2s; display: flex; align-items: center; justify-content: center; gap: 8px;">
                        <span id="optionalIcon">${showOptionalFields ? '▼' : '▶'}</span>
                        <span>${showOptionalFields ? 'Ocultar' : 'Mostrar'} campos opcionales</span>
                        <span style="opacity: 0.5; font-weight: 400;">(teléfono, email, notas)</span>
                    </button>
                </div>
                
                <!-- Campos opcionales colapsables -->
                <div id="optionalFieldsContainer" style="display: ${showOptionalFields ? 'block' : 'none'}; animation: fadeIn 0.3s ease-out;">
                    <div class="form-group">
                        <label class="form-label">📞 Teléfono</label>
                        <input type="tel" id="empPhone" class="form-input" value="${escapeAttr(emp?.phone || '')}" placeholder="+1-809-555-1234">
                    </div>
                    
                    <div class="form-group">
                        <label class="form-label">📧 Correo Electrónico</label>
                        <input type="email" id="empEmail" class="form-input" value="${escapeAttr(emp?.email || '')}" placeholder="empleado@ejemplo.com">
                    </div>
                    
                    <div class="form-group">
                        <label class="form-label">📝 Notas Internas</label>
                        <textarea id="empNotes" class="form-textarea" placeholder="Habilidades, observaciones, historial..." style="min-height: 80px;">${escapeHTML(emp?.notes || '')}</textarea>
                    </div>
                </div>
                
                ${isEdit ? `
                    <div style="margin-top: 16px; padding: 12px; background: rgba(6, 182, 212, 0.05); border-radius: 10px; border: 1px solid rgba(6, 182, 212, 0.1);">
                        <div style="font-size: 0.65rem; color: #06b6d4; margin-bottom: 6px; text-transform: uppercase; font-weight: 800; letter-spacing: 0.05em;">
                            Metadatos del Sistema
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 4px; font-size: 0.75rem;">
                            <div style="display: flex; justify-content: space-between;"><span style="color: #64748b;">ID Interno:</span> <span style="color: #94a3b8; font-family: monospace;">${escapeHTML(emp.id)}</span></div>
                            <div style="display: flex; justify-content: space-between;"><span style="color: #64748b;">Estado:</span> <span style="color: ${emp.active ? '#10b981' : '#f43f5e'}; font-weight: 700;">${emp.active ? 'ACTIVO' : 'INACTIVO'}</span></div>
                        </div>
                    </div>
                ` : ''}
            </div>
        `;

        const modal = new Modal({
            title: `👤 ${mainTitle}`,
            subtitle: subtitle,
            content: contentHTML,
            size: 'medium',
            variant: options.variant || 'modal',
            position: options.position || 'center',
            buttons: [
                { text: 'Cancelar', class: 'btn-secondary', onClick: function() { this.close(); } },
                { text: '💾 Guardar Empleado', class: 'btn-primary', onClick: function() { EmployeeModal.save(this, emp); } }
            ]
        });

        if (typeof HTMLElement !== 'undefined' && options.inlineHost instanceof HTMLElement) {
            const overlay = modal.render();
            const container = overlay.querySelector('[data-modal-container]');
            container.classList.remove('modal-enter', 'modal-visible');
            container.classList.add('employee-inline-editor');
            container.removeAttribute('aria-modal');
            container.setAttribute('role', 'region');
            container.removeAttribute('tabindex');
            modal.element = container;
            if (modal.keydownHandler) {
                document.removeEventListener('keydown', modal.keydownHandler);
                modal.keydownHandler = null;
            }
            modal.close = () => {
                if (options.inlineHost.isConnected) {
                    EmployeeModal.open(employeeId, options);
                }
                return modal;
            };
            options.inlineHost.replaceChildren(container);
        } else {
            modal.open();
        }

        // Listeners Locales
        const body = modal.element;
        void hydrateEmployeeAvatars(body);
        
        // Toggle campos opcionales
        const toggleBtn = body.querySelector('#toggleOptionalBtn');
        const optionalContainer = body.querySelector('#optionalFieldsContainer');
        const optionalIcon = body.querySelector('#optionalIcon');
        
        toggleBtn.addEventListener('click', () => {
            showOptionalFields = !showOptionalFields;
            optionalContainer.style.display = showOptionalFields ? 'block' : 'none';
            optionalIcon.textContent = showOptionalFields ? '▼' : '▶';
            toggleBtn.querySelector('span:nth-child(2)').textContent = `${showOptionalFields ? 'Ocultar' : 'Mostrar'} campos opcionales`;
        });

        attachEmployeePositionEditor({ root: body, state, employee: emp, regularHours,
            readState: getState,
            ensureAttendanceRange: typeof context?.services?.ensureAttendanceRange === 'function'
                ? (start, end) => context.services.ensureAttendanceRange(start, end) : undefined
        });

        // Input de número (remediar el estilo si el usuario escribe)
        const numInput = body.querySelector('#empNumber');
        numInput.addEventListener('input', () => {
            if (numInput.value !== suggestedNumber) {
                numInput.style.borderColor = '';
                numInput.style.background = '';
                numInput.style.color = '';
                numInput.style.fontWeight = '';
                const badge = body.querySelector('#auto-gen-badge');
                if (badge) badge.style.display = 'none';
            }
        });

        const draft = new EmployeeEditorDraft({
            root: body, employee: emp, state, regularHours, readState: getState,
            reload: () => {
                if (options.inlineHost) modal.close();
                else { modal.close(); EmployeeModal.open(employeeId, options); }
            }
        });
        modal.employeeDraft = draft;
        if (options.inlineHost) inlineDrafts.set(options.inlineHost, draft);
        const unsubscribe = eventBus.on('render:complete', () => {
            // EventBus iterates a live listener array. Removing this listener
            // synchronously would skip the next (e.g. the mobile editor).
            if (!body.isConnected) Promise.resolve().then(unsubscribe);
            else draft.refresh();
        });
        const close = modal.close.bind(modal);
        modal.close = () => { unsubscribe(); return close(); };

        return modal;
    }

    static save(modalInstance, existingEmp, { confirmedVersion, leaderChangeFrom } = {}) {
        const el = modalInstance.element;
        // F1.4: alcance activo para sello de nacimiento y detección de duplicados.
        const scope = peekEntityScope();
        const state = getState();
        const draft = modalInstance.employeeDraft;
        const plan = draft?.prepareSave(state) || {
            fields: readEmployeeForm(el, normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay)),
            conflicts: []
        };
        if (plan.error) return window.showAlert(plan.error, 'error');
        if (plan.conflicts.length && confirmedVersion !== plan.version) {
            if (modalInstance._draftConfirmationOpen) return;
            modalInstance._draftConfirmationOpen = true;
            Modal.confirm({
                title: 'Cambios en los mismos campos',
                message: `Recibiste cambios en: ${plan.conflicts.join(', ')}. ¿Guardar tus valores para esos campos? Los campos que no editaste conservarán los datos más recientes.`,
                confirmText: 'Guardar mis cambios', cancelText: 'Seguir editando'
            }).then(confirmed => {
                modalInstance._draftConfirmationOpen = false;
                if (confirmed && el.isConnected) {
                    if (!draft.isCurrent(plan)) {
                        window.showAlert('Llegaron más cambios. Revisa el aviso y vuelve a guardar.', 'warning');
                        return;
                    }
                    EmployeeModal.save(modalInstance, existingEmp, { confirmedVersion: plan.version, leaderChangeFrom });
                }
            });
            return;
        }
        const { number, name, hireDate, phone, email, notes,
            positions: selectedPositions, positionSalaries, positionSalaryModes, positionAssignments: requestedAssignments } = plan.fields;
        // Cambio de líder o pagador individual con días ya registrados en el
        // período abierto: se pregunta desde cuándo vale antes de tocar nada.
        const employeeBefore = draft?.currentEmployee(state) || existingEmp;
        const leaderChangePositions = existingEmp
            ? changedAssignmentPositions(employeeBefore, requestedAssignments, state.positions).filter(id => selectedPositions.includes(id)) : [];
        if (leaderChangePositions.length > 0 && leaderChangeFrom === undefined) {
            const days = countLeaderChangeDays(state, { positionIds: leaderChangePositions,
                periodStart: leaderChangeDateRange(state).periodStart, employeeId: employeeBefore.id });
            if (days > 0) {
                if (modalInstance._leaderChangeQuestionOpen) return;
                modalInstance._leaderChangeQuestionOpen = true;
                askLeaderChangeStart(state, { subject: name || employeeBefore.name, days }).then(fromDate => {
                    modalInstance._leaderChangeQuestionOpen = false;
                    if (fromDate && el.isConnected) EmployeeModal.save(modalInstance, existingEmp, { confirmedVersion, leaderChangeFrom: fromDate });
                });
                return;
            }
        }
        let positionAssignments;
        try {
            positionAssignments = prepareEmployeePositionAssignments(employeeBefore, requestedAssignments, { ...state, settings: getActivePayrollSettings(state), assignmentScope: scope },
                leaderChangeFrom ? leaderChangeEffectiveAt(leaderChangeFrom) : Date.now(), positionSalaries);
        } catch (error) { return window.showAlert(error.message, 'error'); }

        if (!number) return window.showAlert('El número de empleado es obligatorio', 'error');
        if (!name) return window.showAlert('El nombre es obligatorio', 'error');
        if (selectedPositions.length === 0) return window.showAlert('Debes asignar al menos una posición', 'error');

        // Confirmation dialogs can remain open while synchronization changes
        // the employee, attendance or project. Recheck before any mutation.
        const dialogChecks = [];
        const canApply = () => {
            if ((draft && (!el.isConnected || !draft.isCurrent(plan))) || dialogChecks.some(check => !check())) {
                window.showAlert('Llegaron más cambios. Revisa el aviso y vuelve a guardar.', 'warning');
                return false;
            }
            return true;
        };

        // Decisiones del modal de impacto por posiciones removidas con
        // historial (llenadas por _showPositionRemovalImpact). Viven acá para
        // que TODOS los caminos de guardado (normal, intercambio, fusión) las
        // apliquen exactamente una vez, dentro de applyFields.
        let _reassignDecisions = [];
        let _payChanged = false;
        const _reassignTouchedDates = [];

        // Aplica los campos del formulario al empleado (existente o nuevo) con
        // el número indicado. Devuelve el id del empleado afectado.
        const applyFields = (numberToUse) => {
            if (!canApply()) return null;
            if (existingEmp) {
                const empToEdit = state.employees.find(e => e.id === existingEmp.id) || state.employees.find(e => e.key === existingEmp.id);
                if (!empToEdit) return null;
                // Detectar si los puestos cambiaron ANTES de reasignarlos: este
                // modal re-asigna positions en cada guardado, así que sólo se
                // estampa positionsUpdatedAt cuando de verdad cambian (si no,
                // editar el teléfono pisaría los puestos del otro dispositivo).
                const posChanged = positionsChanged(
                    empToEdit.positions, selectedPositions,
                    empToEdit.positionSalaries, positionSalaries
                ) || assignmentConfigurationChanged(empToEdit.positionAssignments, positionAssignments);
                // Una tarifa personal nueva alcanza los días ya registrados del período abierto: se avisa.
                _payChanged = selectedPositions.some(positionId =>
                    payRateChanged(empToEdit.positionSalaries?.[positionId], positionSalaries?.[positionId]));
                empToEdit.number = numberToUse;
                empToEdit.name = name;
                empToEdit.positions = selectedPositions;
                empToEdit.positionSalaries = positionSalaries;
                empToEdit.positionSalaryModes = positionSalaryModes;
                if (Object.keys(positionAssignments).length) empToEdit.positionAssignments = positionAssignments;
                empToEdit.hireDate = hireDate;
                empToEdit.phone = phone;
                empToEdit.email = email;
                empToEdit.notes = notes;
                const now = Date.now();
                empToEdit.updatedAt = now;
                if (posChanged) empToEdit.positionsUpdatedAt = now;
                empToEdit._isDirty = true;

                // Reasignación de días decidida en el modal de impacto: los
                // días trabajados con la posición removida se reescriben a la
                // posición elegida, dentro de batchSetState y con rebuild del
                // índice (mismo contrato que el purge de historial). Las
                // fechas tocadas se acumulan para subirlas por el canal daily.
                if (leaderChangeFrom && leaderChangePositions.length > 0) {
                    // Los días desde la fecha elegida pasan al nuevo equipo y
                    // suben por el canal diario en el mismo guardado.
                    const teamPlan = planEmployeeLeaderChange({ ...state, settings: getActivePayrollSettings(state) },
                        { employeeId: empToEdit.id, positionIds: leaderChangePositions, fromDate: leaderChangeFrom });
                    if (teamPlan.dateKeys.length > 0) {
                        stateManager.batchSetState(() => {
                            Object.assign(state.attendance, teamPlan.records);
                            buildAttendanceIndex();
                        });
                        _reassignTouchedDates.push(...teamPlan.dateKeys);
                    }
                }
                if (_reassignDecisions.length > 0) {
                    stateManager.batchSetState(() => {
                        for (const d of _reassignDecisions) {
                            const r = reassignPositionDays(state.attendance, {
                                employeeId: empToEdit.id, fromId: d.fromId, toId: d.toId
                            });
                            _reassignTouchedDates.push(...r.dateKeys);
                        }
                        buildAttendanceIndex();
                    });
                }
                stageSaAudit('employees', empToEdit);
                return empToEdit.id;
            }
            const newId = 'emp-' + Date.now();
            const nowNew = Date.now();
            state.employees.push({
                id: newId, key: newId, number: numberToUse, name,
                positions: selectedPositions, positionSalaries, positionSalaryModes, positionAssignments, active: true,
                hireDate, phone, email, notes,
                statusHistory: [{ date: hireDate, active: true, timestamp: nowNew }],
                // Empleado nuevo: sus puestos se asignan por primera vez ahora,
                // así que positionsUpdatedAt arranca con el mismo timestamp.
                updatedAt: nowNew, positionsUpdatedAt: nowNew, _isDirty: true,
                // F1.4: sello de nacimiento — sólo con flag ON; ausente ⇒
                // proyecto predeterminado (F0.4 §2). Nunca se pisa al editar.
                ...(scope.enabled ? { projectId: scope.projectId } : {})
            });
            stageSaAudit('employees', state.employees.find(e => e.id === newId));
            return newId;
        };

        const finish = (msg) => {
            // El toast lo emite SaveOutcomeNotifier con el resultado REAL del
            // guardado. El msg (puede traer HTML del icono) se usa como label.
            const label = msg ? String(msg).replace(/<[^>]*>/g, '').trim() : null;
            const opts = label ? { announce: label } : {};
            // Fechas reasignadas → suben por el canal daily en el MISMO
            // guardado (un daily por fecha, un solo mirror). immediate: un
            // cambio de montos históricos no debe perderse en un F5 dentro
            // de la ventana de debounce.
            if (_reassignTouchedDates.length > 0) {
                opts.dateKeys = [...new Set(_reassignTouchedDates)];
                opts.immediate = true;
            }
            context.saveToLocalStorage(Object.keys(opts).length > 0 ? opts : undefined);
            context.render();
            modalInstance.close();
            if (_payChanged) notifyPayRateChange(state, { subject: `Tarifa personal de ${name}` });
        };

        const continueSave = () => {
            if (!canApply()) return;
            // 🔢 Conflicto de número: otro empleado ya tiene esta ficha.
            // En vez de bloquear, ofrecemos resolución: cancelar, intercambiar
            // o fusionar (misma persona). F1.4: la colisión sólo cuenta dentro
            // del mismo proyecto efectivo (#12 en A y #12 en B conviven).
            const duplicate = state.employees.find(e =>
                sameEmployeeNumber(e.number, number)
                && (!existingEmp || e.id !== existingEmp.id)
                && entityInScope(e, scope)
            );
            if (duplicate) {
                const employeesVersion = JSON.stringify(state.employees);
                dialogChecks.push(() => JSON.stringify(getState().employees) === employeesVersion);
                EmployeeModal._showNumberConflict({
                    intendedNumber: number, editingName: name, existingEmp: draft?.currentEmployee(state) || existingEmp, duplicate,
                    applyFields, finish, state
                });
                return;
            }

            if (!applyFields(number)) return;
            // Label de ACCIÓN para el toast (el SaveOutcomeNotifier lo envuelve en
            // "Guardando — … · en este equipo"). Sin "correctamente" ni ícono: el
            // mensaje de éxito lo arma el notifier con el resultado real.
            finish(`Empleado ${name} ${existingEmp ? 'actualizado' : 'creado'}`);
        };

        // 🛡️ Posiciones REMOVIDAS con días trabajados: interponer el modal de
        // impacto ANTES de aplicar nada. El default del producto es conservar
        // el historial (el pasado es un hecho); reasignar esos días a otra
        // posición del empleado es opt-in explícito con el impacto a la vista.
        if (existingEmp) {
            const current = state.employees.find(e => e.id === existingEmp.id) || state.employees.find(e => e.key === existingEmp.id);
            const prevPositions = Array.isArray(current?.positions) ? current.positions : [];
            const removedWithHistory = prevPositions
                .filter(pid => !selectedPositions.includes(pid))
                .map(pid => ({ pid, audit: collectPositionDays(state.attendance, { employeeId: current.id, positionId: pid }) }))
                .filter(x => x.audit.count > 0);
            if (removedWithHistory.length > 0) {
                const impactVersion = () => JSON.stringify(removedWithHistory.map(({ pid }) => {
                    const attendance = getState().attendance;
                    const audit = collectPositionDays(attendance, { employeeId: current.id, positionId: pid });
                    return audit.keys.map(key => [key, attendance[key]]);
                }));
                const originalImpact = impactVersion();
                dialogChecks.push(() => impactVersion() === originalImpact);
                EmployeeModal._showPositionRemovalImpact({
                    emp: current, items: removedWithHistory, remaining: selectedPositions, state,
                    onDecide: (decisions) => { _reassignDecisions = decisions; continueSave(); }
                });
                return; // Cancelar en el modal de impacto aborta el guardado (el form queda abierto)
            }
        }
        continueSave();
    }

    /**
     * Modal de resolución de conflicto de número de ficha.
     * Opciones: Cancelar · Intercambiar (solo al editar) · Fusionar.
     */
    static _showNumberConflict({ intendedNumber, editingName, existingEmp, duplicate, applyFields, finish, state }) {
        const oldNumber = existingEmp ? existingEmp.number : null;
        const who = editingName || (existingEmp && existingEmp.name) || 'Este empleado';
        const duplicateNumber = String(duplicate?.number ?? intendedNumber).trim();
        const equivalentHint = duplicateNumber !== String(intendedNumber).trim()
            ? ` <span style="color:#fbbf24">(equivale a #${escapeHTML(duplicateNumber)})</span>`
            : '';

        const content = `
            <div style="padding:4px 2px;">
                <p style="color:#e2e8f0;margin:0 0 10px;line-height:1.4;">
                    El número <strong>#${escapeHTML(intendedNumber)}</strong>${equivalentHint} ya está asignado a
                    <strong>${escapeHTML(duplicate.name)}</strong>.
                </p>
                <p style="color:#94a3b8;font-size:0.85rem;margin:0;">¿Qué deseas hacer?</p>
            </div>`;

        const buttons = [
            { text: 'Cancelar', class: 'btn-secondary', onClick: function () { this.close(); } }
        ];

        // Intercambiar solo tiene sentido al editar un empleado con número previo.
        if (existingEmp && oldNumber && !sameEmployeeNumber(oldNumber, intendedNumber)) {
            buttons.push({
                text: `🔁 Intercambiar (#${oldNumber} ↔ #${intendedNumber})`,
                class: 'btn-primary',
                onClick: function () {
                    if (!applyFields(oldNumber)) { this.close(); return; } // aplica edits con el número viejo
                    swapEmployeeNumbers(existingEmp.id, duplicate.id); // luego intercambia
                    this.close();
                    finish(`🔁 Números intercambiados: ${who} #${intendedNumber}, ${duplicate.name} #${oldNumber}`);
                }
            });
        }

        buttons.push({
            text: '🤝 Es la misma persona (fusionar)',
            class: 'btn-primary',
            onClick: function () {
                const editedId = applyFields(intendedNumber);
                if (!editedId) { this.close(); return; }
                // Master = el de más asistencia (conserva la identidad más completa).
                // Fase 1 (U2c): un tombstone no cuenta como asistencia real.
                const attCount = (id) => {
                    const prefix = `${id}-`;
                    return Object.entries(state.attendance || {})
                        .filter(([k, v]) => k.startsWith(prefix) && v.deletedAt == null).length;
                };
                let masterId = duplicate.id, dupId = editedId;
                if (attCount(editedId) >= attCount(duplicate.id)) { masterId = editedId; dupId = duplicate.id; }
                // Servicio único: lápida con mergedIntoId (no un borrado directo
                // que otro dispositivo o un respaldo podían revertir).
                mergeDuplicateEmployees({ masterId, duplicateIds: [dupId] });
                setTimeout(() => { purgeMergedEmployeesFromLocalStore().catch(() => 0); }, 2000);
                this.close();
                finish(`🤝 ${who} y ${duplicate.name} fusionados en un solo empleado (#${intendedNumber})`);
            }
        });

        new Modal({ title: '⚠️ Número de ficha en uso', content, size: 'small', buttons }).open();
    }

    /**
     * Modal de impacto al REMOVER una posición con días trabajados.
     *
     * Muestra el alcance real (días, rango de fechas, horas y plata estimada)
     * y ofrece, en este orden de seguridad:
     *   1. Conservar historial (recomendado): el pasado queda intacto — la
     *      posición sigue en el catálogo, así que esos días siguen resolviendo
     *      su nombre y tarifa. Solo se desasigna hacia adelante.
     *   2. Reasignar esos días a otra posición del empleado: reescritura
     *      EXPLÍCITA del pasado, con advertencia de que los montos históricos
     *      cambian (si ya se pagaron, los reportes dejan de cuadrar).
     *   3. Cancelar: aborta el guardado entero (el formulario queda abierto).
     *
     * Si se removieron varias posiciones con historial, se decide una por una
     * (cadena secuencial de modales). onDecide recibe las reasignaciones
     * elegidas [{fromId, toId}] (vacío si conservó todo).
     */
    static _showPositionRemovalImpact({ emp, items, remaining, state, onDecide }) {
        const rateOf = (posId) =>
            Number(emp.positionSalaries?.[posId]) ||
            Number((state.positions.find(p => p.id === posId) || {}).hourlyRate) || 0;
        const posName = (posId) => (state.positions.find(p => p.id === posId) || {}).name || String(posId);

        const decisions = [];
        const step = (i) => {
            if (i >= items.length) {
                onDecide(decisions.filter(Boolean));
                return;
            }
            const { pid, audit } = items[i];
            const safeHours = toFiniteNumber(audit.totalHours);
            const safeCount = toFiniteNumber(audit.count);
            const fromRate = rateOf(pid);
            const fromMoney = Math.round(safeHours * fromRate);
            const destinations = remaining.filter(id => id !== pid);
            const selectId = `reassign-dest-select-${i}`;

            const options = destinations.map(id => {
                const r = rateOf(id);
                const est = Math.round(safeHours * r);
                return `<option value="${escapeAttr(id)}">${escapeHTML(posName(id))} — $${r}/hr (≈ $${est.toLocaleString()})</option>`;
            }).join('');

            const content = `
                <div style="padding:4px 2px; display:flex; flex-direction:column; gap:10px;">
                    <p style="color:#e2e8f0;margin:0;line-height:1.5;">
                        <strong>${escapeHTML(emp.name)}</strong> trabajó
                        <strong>${safeCount} día${safeCount === 1 ? '' : 's'}</strong> como
                        <strong>${escapeHTML(posName(pid))}</strong>
                        entre <strong>${escapeHTML(audit.firstDate)}</strong> y <strong>${escapeHTML(audit.lastDate)}</strong>
                        (${safeHours}h ≈ $${fromMoney.toLocaleString()}).
                    </p>
                    <p style="color:#94a3b8;font-size:0.85rem;margin:0;line-height:1.5;">
                        Al quitarle la posición, su historial NO se pierde: esos días
                        seguirán registrados como ${escapeHTML(posName(pid))}. Solo deja
                        de estar disponible hacia adelante.
                    </p>
                    ${destinations.length > 0 ? `
                    <div style="background:rgba(234,179,8,0.08);border:1px solid rgba(234,179,8,0.25);border-radius:8px;padding:10px;">
                        <p style="color:#eab308;font-size:0.85rem;margin:0 0 8px;line-height:1.5;">
                            ⚠️ Si preferís reasignar esos días a otra de sus posiciones,
                            los montos históricos de nómina CAMBIAN — y si esos días ya
                            fueron pagados, tus reportes dejarán de cuadrar con lo pagado.
                        </p>
                        <label for="${selectId}" style="color:#94a3b8;font-size:0.8rem;">Reasignar a:</label>
                        <select id="${selectId}" class="form-input" style="width:100%;margin-top:4px;">${options}</select>
                    </div>` : ''}
                </div>`;

            const buttons = [
                {
                    text: '🛡️ Conservar historial (recomendado)',
                    class: 'btn-primary',
                    onClick: function () {
                        decisions.push(null);
                        this.close();
                        step(i + 1);
                    }
                }
            ];
            if (destinations.length > 0) {
                buttons.push({
                    text: '🔁 Reasignar esos días',
                    class: 'btn-secondary',
                    onClick: function () {
                        const sel = document.getElementById(selectId);
                        const toId = sel && sel.value ? sel.value : destinations[0];
                        decisions.push({ fromId: pid, toId });
                        this.close();
                        step(i + 1);
                    }
                });
            }
            buttons.push({
                // Cancelar aborta TODO el guardado: ni step(i+1) ni onDecide.
                text: 'Cancelar',
                class: 'btn-secondary',
                onClick: function () { this.close(); }
            });

            new Modal({
                title: `⚠️ ${posName(pid)}: días trabajados`,
                content, size: 'medium', buttons
            }).open();
        };
        step(0);
    }
}
