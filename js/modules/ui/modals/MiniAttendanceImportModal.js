import { ensureCss } from '../../utils/LazyCss.js';
import { escapeHTML } from '../../utils/Sanitize.js';
import { entityInScope } from '../../features/projects/ProjectContext.js';
import { effectiveProjectId } from '../../features/projects/EntityProjectScope.js';
import { ensureExcelJSLoaded } from '../../utils/LazyExcelJS.js';
import { readRevisionesAttendanceWorkbook, createRevisionesForceApproval, revisionesForceMatches } from '../../features/attendance/RevisionesExcelImport.js';
import { Modal } from '../../components/Modal.js';
import { eventBus } from '../../core/Events.js';
import { parseMiniAttendanceReport } from '../../features/attendance/MiniAttendanceParser.js';
import {
    buildMiniAttendanceApplyPlan,
    getMiniAttendanceDecisionHours,
    getMiniAttendanceExistingHours,
    existingProjection,
    confirmMiniAttendanceDraftDate,
    createMiniAttendanceConflictPlan,
    createMiniAttendanceDraft,
    createMiniAttendanceDraftFromConsolidatedDay,
    editMiniAttendanceDraftRow,
    excludeMiniAttendanceDraftRow,
    isMiniAttendanceEmployeeEligible,
    normalizeMiniAttendanceName,
    normalizeMiniAttendanceNumber,
    rankMiniAttendanceEmployeeSuggestions,
    reactivateMiniAttendanceDraftEmployee,
    reviewMiniAttendanceConflict,
    reviewMiniAttendanceDraftRow,
    setMiniAttendanceAllocationMode,
    suggestMiniAttendanceDate
} from '../../features/attendance/MiniAttendanceDraft.js';
import { applyMiniAttendancePlan } from '../../features/attendance/MiniAttendanceImportService.js';
import { buildMiniAttendanceReviewViewModel } from '../MiniAttendanceReviewViewModel.js';
import { MiniTextComparisonAdapter } from '../MiniTextComparisonAdapter.js';
import { state, stateManager, toRaw } from '../../core/AppState.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { getDateKey } from '../../utils/DateUtils.js';
import {
    consolidateAttendanceSubmissions,
    groupConsolidatedAttendance,
    buildConsolidationProposal
} from '../../features/attendance/AttendanceConsolidation.js';
import {
    createMultiDayAttendanceResolver,
    isSafeBulkSaConflict
} from '../../features/attendance/MultiDayAttendanceResolver.js';
import { P2P_SUCCESS_EVENTS, signalP2PSuccess } from '../../features/p2p/P2PSuccessFeedback.js';
import { confirmMiniImportDates } from '../../features/attendance/MiniImportDateGuard.js';
import {
    TEXT_ATTENDANCE_PEER_ID,
    attendanceItemsFromDraftRows,
    attendanceProposalPeerId,
    buildAttendanceEmployeeProposals,
    hasEmployeeProfile,
    textRowLocalId
} from '../../features/attendance/MiniAttendanceEmployeeProposal.js';

let nextControlId = 1;
let nextEmployeePickerId = 1;

function defaultReactivateEmployee(employeeId) {
    const currentState = stateManager?.getState() || state;
    const emp = currentState?.employees?.find(e => e.id === employeeId || e.key === employeeId);
    if (!emp) throw new Error(`Empleado no encontrado en SA: ${employeeId}`);
    const changeDate = getDateKey(new Date());
    stateManager.batchSetState(() => {
        emp.active = true;
        emp.lastStatusChange = changeDate;
        emp.updatedAt = Date.now();
        emp._isDirty = true;
        if (!Array.isArray(emp.statusHistory)) emp.statusHistory = [];
        emp.statusHistory.push({
            date: changeDate,
            active: true,
            timestamp: Date.now()
        });
    });
    saveApplicationData();
    return emp;
}

function element(tag, text = null, attributes = {}) {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    for (const [name, value] of Object.entries(attributes)) {
        if (name === 'className') node.className = value;
        else if (name === 'dataset') Object.assign(node.dataset, value);
        else if (name in node) node[name] = value;
        else node.setAttribute(name, value);
    }
    return node;
}

// Loaded on demand: the intake store and review are only needed when SA creates or
// links an employee from the profile (salary and position) that Mini reported.
async function loadEmployeeIntakeDependencies() {
    const [{ miniEmployeeIntakeStore }, { renderEmployeeIntakeReview }, { getEntityScope }] = await Promise.all([
        import('../../features/p2p/MiniEmployeeIntakeStore.js'),
        import('../../features/p2p/MiniEmployeeIntakeUI.js'),
        import('../../features/projects/ProjectContext.js')
    ]);
    return {
        store: miniEmployeeIntakeStore,
        resolveScope: getEntityScope,
        async openReview(entry) {
            const content = document.createElement('div');
            const review = new Modal({ title: 'Personal de Mini', size: 'large', content });
            review.open();
            try {
                await renderEmployeeIntakeReview(content, entry, { onBack: () => review.close() });
            } catch (error) {
                review.close();
                throw error;
            }
        }
    };
}

function summaryHourNumber(value) {
    return String(Math.round((Number(value) || 0) * 100) / 100);
}

function summaryHourSplit({normalHours, overtimeHours}) {
    const normal = summaryHourNumber(normalHours);
    const extra = summaryHourNumber(overtimeHours);
    return Number(extra) > 0 ? `${normal}+${extra} h` : `${normal} h`;
}

function renderSummaryHours(hours) {
    const normal = summaryHourNumber(hours.normalHours);
    const extra = summaryHourNumber(hours.overtimeHours);
    const split = Number(extra) > 0;
    const label = split ? `${normal} h normales + ${extra} h extra (${summaryHourNumber(hours.totalHours)} h totales)` : `${normal} h normales`;
    const display = element('span', null, { className:'mini-import-summary-hours', title:label,
        'aria-label':label, dataset:{ miniSummaryHours: '' } });
    display.append(document.createTextNode(normal));
    if (split) display.append(element('span', `+${extra}`, {className:'mini-import-summary-extra'}));
    display.append(document.createTextNode(' h'));
    return display;
}

function renderSummarySAHours(summary) {
    if (!summary.hoursChanged) return renderSummaryHours(summary.saHours);
    const previousLabel = summary.previousHours ? summaryHourSplit(summary.previousHours) : 'Sin marca previa';
    const origin = summary.foreignPrevious ? 'Otra obra' : 'SA antes';
    const label = `${origin}: ${previousLabel}. SA después: ${summaryHourSplit(summary.saHours)}.`;
    const transition = element('span', null, {
        className:'mini-import-summary-transition', dataset:{miniSummaryTransition:''},
        role:'group', 'aria-label':label, title:label
    });
    const before = element('span', null, { className:'mini-import-summary-before', dataset:{miniSummaryBefore:''} });
    if (summary.foreignPrevious) before.append(element('small', 'Otra obra', {className:'mini-import-summary-foreign-origin'}));
    before.append(summary.previousHours ? renderSummaryHours(summary.previousHours) :
        element('span','—',{'aria-label':'Sin marca previa',title:'Sin marca previa'}));
    const arrow = element('span', '→', {className:'mini-import-summary-arrow','aria-hidden':'true'});
    const after = element('span', null, {className:'mini-import-summary-after',dataset:{miniSummaryAfter:''}});
    after.append(renderSummaryHours(summary.saHours));
    const next = element('span', null, {className:'mini-import-summary-next'});
    next.append(arrow,after);
    transition.append(before,next);
    return transition;
}

function actionButton(text, action, disabled = false) {
    return element('button', text, {
        type: 'button',
        className: 'mini-import-action',
        disabled,
        dataset: { miniAction: action }
    });
}

function renderChip(text) {
    return element('div', text, { className: 'mini-import-chip' });
}

function chevronSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'mini-import-substep-chevron');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M6 9l6 6 6-6');
    svg.appendChild(path);
    return svg;
}

function closeSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '17');
    svg.setAttribute('height', '17');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    const first = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    first.setAttribute('d', 'M6 6l12 12');
    const second = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    second.setAttribute('d', 'M18 6 6 18');
    svg.append(first, second);
    return svg;
}

function pencilSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({
        viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none',
        stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round',
        'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
    })) svg.setAttribute(name, value);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M12 20h9M16 4a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L16 4zM14 6l3 3');
    svg.append(path);
    return svg;
}

function resolvedCheckSvg(label = 'Resuelto') {
    const wrap = element('span', null, {
        className: 'mini-row-resolved-icon',
        role: 'img',
        title: label,
        'aria-label': label
    });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M20 6 9 17l-5-5');
    svg.appendChild(path);
    wrap.appendChild(svg);
    return wrap;
}

/**
 * Tarjeta de resumen: cifra grande y etiqueta corta. El texto accesible y el
 * textContent siguen siendo «Etiqueta: N».
 */
function summaryTile(label, value, className) {
    const tile = element('span', null, { className: `mini-badge mini-summary-tile ${className}` });
    // Orden de lectura «Etiqueta: N»; el CSS pone la cifra arriba.
    tile.append(
        element('span', label, { className: 'mini-summary-label' }),
        element('span', ': ', { className: 'mini-summary-sep' }),
        element('span', String(value), { className: 'mini-summary-value' })
    );
    return tile;
}

function personInitials(name) {
    return String(name || '?').trim().split(/\s+/).map(part => part[0] || '').join('').slice(0, 2).toUpperCase() || '?';
}

function selectedCheckSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'mini-source-choice-check');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M20 6 9 17l-5-5');
    svg.appendChild(path);
    return svg;
}

function comparisonArrowSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'mini-sa-compare-arrow');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M5 12h14M14 7l5 5-5 5');
    svg.appendChild(path);
    return svg;
}

function isIncorporatedDraft(draft) {
    return draft?.status === 'incorporated' || draft?.status === 'imported';
}

function draftHasActualAttendance(draft) {
    const rows = draft?.sourceSnapshot?.rows;
    if (!Array.isArray(rows)) return true;
    return rows.some(row => row?.status === 'present' && (Number(row.normalHours || 0) + Number(row.overtimeHours || 0)) > 0);
}

function draftIsActionableRevision(draft) {
    if (draftHasActualAttendance(draft)) return true;
    return draft?.versioning?.role === 'current' &&
        Number(draft?.versioning?.updateCount || 0) > 0 &&
        draft?.versioning?.diffFromOriginal?.changed === true;
}

function humanMiniLabel(mini) {
    if (!mini || typeof mini !== 'object') return 'Mini';
    const alias = typeof mini.alias === 'string' ? mini.alias.trim() : '';
    const name = typeof mini.name === 'string' ? mini.name.trim() : '';
    const displayName = typeof mini.displayName === 'string' ? mini.displayName.trim() : '';
    if (name && alias && alias !== name) return `${name} (${alias})`;
    return name || alias || displayName || 'Mini';
}

function humanSourceLabel(source) {
    if (!source || typeof source !== 'object') return 'Mini';
    const peerName = typeof source.sourcePeerName === 'string' ? source.sourcePeerName.trim() : '';
    if (peerName) return peerName;
    return 'Mini';
}

function humanDraftSourceLabel(draft) {
    const peerName = draft?.metadata?.sourcePeerName || draft?.sourceSnapshot?.scope?.sourcePeerName;
    if (typeof peerName === 'string' && peerName.trim()) return peerName.trim();
    return 'Mini desconocido';
}

function renderCountBadge(count, options = {}) {
    const numeric = Number(count);
    const safe = Number.isFinite(numeric) && numeric >= 0 ? Math.floor(numeric) : 0;
    const label = typeof options.label === 'string' && options.label.trim() ? options.label.trim() : 'elementos';
    const tone = typeof options.tone === 'string' && options.tone.trim() ? options.tone.trim() : 'accent';
    const hideWhenZero = options.hideWhenZero !== false;
    const badge = element('span', String(safe), {
        className: `mini-count-badge is-${tone}`,
        dataset: { miniCountBadge: '', miniCountValue: String(safe) }
    });
    badge.setAttribute('aria-label', `${safe} ${label}`);
    // The number itself is the visual; AT gets the full count phrase.
    badge.setAttribute('role', 'status');
    if (hideWhenZero && safe === 0) badge.hidden = true;
    return badge;
}

function closeOpenTechnicalPopups(scope = null) {
    const root = scope && scope.querySelectorAll ? scope : (typeof document !== 'undefined' ? document : null);
    if (!root) return;
    root.querySelectorAll('[data-mini-technical-popup-overlay]').forEach(overlay => {
        const trigger = overlay._miniTrigger || null;
        try { overlay.remove(); } catch (_) {}
        if (trigger && trigger.isConnected) {
            try { trigger.setAttribute('aria-expanded', 'false'); } catch (_) {}
        }
    });
}

function openTechnicalPopup(trigger, items, options = {}) {
    if (!trigger || !(trigger instanceof HTMLElement)) return;
    const scope = trigger.closest('.mini-attendance-import') || trigger.parentElement || document.body;
    closeOpenTechnicalPopups(scope === document.body ? document : scope);
    // If the same trigger was open, closing above is enough (toggle behaviour).
    trigger.setAttribute('aria-expanded', 'true');
    const overlay = element('div', null, {
        className: 'mini-technical-popup-overlay',
        dataset: { miniTechnicalPopupOverlay: '' }
    });
    overlay._miniTrigger = trigger;
    const dialog = element('div', null, {
        className: 'mini-technical-popup',
        dataset: { miniTechnicalPopup: '' }
    });
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', options.dialogLabel || 'Detalles técnicos');
    dialog.setAttribute('aria-modal', 'false');
    const header = element('div', null, { className: 'mini-technical-popup-header' });
    header.append(element('strong', options.dialogLabel || 'Detalles técnicos'));
    const closeBtn = element('button', null, {
        type: 'button',
        className: 'mini-technical-popup-close',
        dataset: { miniTechnicalClose: '' },
        'aria-label': 'Cerrar detalles técnicos'
    });
    closeBtn.textContent = '✕';
    const close = () => {
        try { overlay.remove(); } catch (_) {}
        try { trigger.setAttribute('aria-expanded', 'false'); } catch (_) {}
        try { trigger.focus({ preventScroll: true }); } catch (_) { try { trigger.focus(); } catch (_) {} }
        if (typeof document !== 'undefined' && document.removeEventListener && close._onKey) {
            document.removeEventListener('keydown', close._onKey);
        }
    };
    const onKey = (event) => {
        if (event?.key === 'Escape') {
            event.stopPropagation();
            close();
        }
    };
    close._onKey = onKey;
    if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('keydown', onKey);
    }
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (event) => {
        if (event.target === overlay) close();
    });
    header.append(closeBtn);
    dialog.append(header);
    const list = element('div', null, { className: 'mini-technical-details-list' });
    items.forEach(text => list.append(element('div', text, { className: 'mini-technical-details-row' })));
    dialog.append(list);
    overlay.append(dialog);
    scope.append(overlay);
    try { closeBtn.focus({ preventScroll: true }); } catch (_) { try { closeBtn.focus(); } catch (_) {} }
}

function technicalDetailsDisclosure(lines, options = {}) {
    const items = Array.isArray(lines) ? lines.filter(text => typeof text === 'string' && text.trim()) : [];
    if (!items.length) return null;
    const wrap = element('div', null, {
        className: 'mini-technical-wrap',
        dataset: { miniTechnicalDetails: '' }
    });
    const trigger = element('button', 'Detalles', {
        type: 'button',
        className: 'mini-technical-trigger',
        dataset: { miniTechnicalTrigger: '' }
    });
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    const countLabel = options.triggerAriaLabel || `Ver detalles técnicos, ${items.length} elementos`;
    trigger.setAttribute('aria-label', countLabel);
    trigger.addEventListener('click', () => {
        const isOpen = trigger.getAttribute('aria-expanded') === 'true' &&
            Boolean(trigger.closest('.mini-attendance-import')?.querySelector('[data-mini-technical-popup-overlay]'));
        if (isOpen) {
            const scope = trigger.closest('.mini-attendance-import') || document;
            closeOpenTechnicalPopups(scope);
            trigger.setAttribute('aria-expanded', 'false');
            return;
        }
        openTechnicalPopup(trigger, items, options);
    });
    wrap.append(trigger);
    return wrap;
}

function draftTechnicalLines(draft) {
    const snapshot = draft?.sourceSnapshot || {};
    return [
        draft?.submissionId ? `Envío: ${draft.submissionId}` : '',
        snapshot?.submissionId && snapshot.submissionId !== draft?.submissionId ? `Envío original: ${snapshot.submissionId}` : '',
        snapshot?.deviceId ? `Dispositivo: ${snapshot.deviceId}` : '',
        draft?.metadata?.sourcePeerId ? `Mini (técnico): ${draft.metadata.sourcePeerId}` : '',
        snapshot?.scope?.sourceId ? `Origen: ${snapshot.scope.sourceId}` : ''
    ];
}

function consolidationTechnicalLines(item) {
    const lines = [];
    if (item?.saEmployeeId) lines.push(`Empleado SA (técnico): ${item.saEmployeeId}`);
    const seen = new Set();
    (item?.sources || []).forEach(source => {
        const key = `${source?.submissionId || ''}|${source?.deviceId || ''}|${source?.sourcePeerId || ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        if (source?.submissionId) lines.push(`Envío: ${source.submissionId}`);
        if (source?.deviceId) lines.push(`Dispositivo: ${source.deviceId}`);
        if (source?.sourcePeerId) lines.push(`Mini (técnico): ${source.sourcePeerId}`);
    });
    return lines;
}

function renderTopbar(step, totalSteps, title = 'Importar asistencia desde Mini', subtitle = '', chipText = '', onClose = null, progressOptions = null) {
    const bar = element('div', null, { className: 'mini-import-topbar' });
    const brand = element('div', null, { className: 'mini-import-topbar-brand' });
    const img = element('img', null, { src: 'icon-512.png', alt: '', width: '28', height: '28' });
    img.addEventListener('error', () => { img.style.display = 'none'; });
    const brandText = element('div');
    brandText.append(
        element('div', title, { className: 'mini-import-topbar-title' }),
        element('div', subtitle || `Paso ${step}`, { className: 'mini-import-topbar-subtitle' })
    );
    brand.append(img, brandText);

    const centerDate = typeof progressOptions?.centerDate === 'string' ? progressOptions.centerDate.trim() : '';
    const centerDay = typeof progressOptions?.dayText === 'string' ? progressOptions.dayText.trim() : '';
    let centerEl = null;
    if (centerDate || centerDay) {
        centerEl = element('div', null, {
            className: 'mini-import-topbar-center',
            dataset: { miniTopbarWorkdate: '' }
        });
        const centerLabel = [centerDate, centerDay].filter(Boolean).join(' · ');
        centerEl.setAttribute('aria-label', centerLabel);
        centerEl.setAttribute('role', 'status');
        if (centerDate) {
            centerEl.append(element('div', centerDate, {
                className: 'mini-import-topbar-date',
                dataset: { miniTopbarDate: '' }
            }));
        }
        if (centerDay) {
            centerEl.append(element('div', centerDay, {
                className: 'mini-import-topbar-day',
                dataset: { miniTopbarDay: '' }
            }));
        }
    }

    const rightGroup = element('div', null, { className: 'mini-import-topbar-right' });
    if (chipText) {
        rightGroup.append(element('div', chipText, { className: 'mini-import-chip mini-import-topbar-chip' }));
    }
    const stepText = progressOptions?.stepText || `${step}/${totalSteps}`;
    const stepEl = element('div', stepText, { className: 'mini-import-topbar-step' });
    if (progressOptions?.stepAriaLabel) stepEl.setAttribute('aria-label', progressOptions.stepAriaLabel);
    else stepEl.setAttribute('aria-label', subtitle || `${step} de ${totalSteps}`);
    rightGroup.append(stepEl);

    if (onClose) {
        const closeBtn = element('button', null, {
            type: 'button',
            className: 'mini-import-topbar-close',
            'aria-label': 'Cerrar',
            title: 'Cerrar'
        });
        closeBtn.append(closeSvg());
        closeBtn.addEventListener('click', onClose);
        rightGroup.append(closeBtn);
    }

    const now = Number.isFinite(Number(progressOptions?.now)) ? Number(progressOptions.now) : step;
    const min = Number.isFinite(Number(progressOptions?.min)) ? Number(progressOptions.min) : 1;
    const max = Number.isFinite(Number(progressOptions?.max)) && Number(progressOptions.max) > 0
        ? Number(progressOptions.max)
        : totalSteps;
    const safeMax = max > 0 ? max : 1;
    const safeNow = Math.max(min, Math.min(now, safeMax));
    const percent = Math.round((safeNow / safeMax) * 100);
    const progress = element('div', null, {
        className: 'mini-import-progress-bar',
        style: `width: ${percent}%;`,
        role: 'progressbar',
        'aria-valuemin': String(min),
        'aria-valuemax': String(safeMax),
        'aria-valuenow': String(safeNow),
        'aria-label': progressOptions?.ariaLabel || subtitle || title
    });
    if (centerEl) bar.append(brand, centerEl, rightGroup, progress);
    else bar.append(brand, rightGroup, progress);
    return bar;
}

function dateBlockerText(code) {
    const messages = {
        date_confirmation_required: 'Confirma la fecha completa antes de continuar.',
        date_hint_mismatch: 'La fecha seleccionada no coincide con el encabezado de Mini.',
        invalid_iso_date: 'Ingresa una fecha válida con año, mes y día.'
    };
    return messages[code] || code;
}

function modeLabel(mode) {
    return mode === 'split_at_regular_limit'
        ? 'Separar normales y extra'
        : 'Todas las horas como normales';
}

function matchLabel(status) {
    const labels = {
        number_match: 'Coincidencia por número',
        number_name_match: 'Coincidencia por número y nombre',
        name_suggestion: 'Sugerencia por nombre',
        remembered_match: 'Coincidencia recordada',
        ambiguous: 'Requiere seleccionar empleado',
        unmatched: 'Sin coincidencia',
        confirmed: 'Empleado confirmado'
    };
    return labels[status] || 'Requiere revisión';
}

function displayDate(isoDate) {
    const [year, month, day] = String(isoDate || '').split('-');
    return year && month && day ? `${day}/${month}/${year}` : '';
}

function formatMiniDate(value) {
    if (!value) return 'Sin registro';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('es-DO') : 'Sin registro';
}


function versionDiffSummaryText(diff) {
    const summary = diff?.summary || {};
    const parts = [];
    const add = (count, singular, plural) => { if (count) parts.push(`${count} ${count === 1 ? singular : plural}`); };
    add(summary.hoursChanged, 'hora modificada', 'horas modificadas');
    add(summary.attendanceAdded, 'asistencia agregada', 'asistencias agregadas');
    add(summary.attendanceRemoved, 'asistencia eliminada', 'asistencias eliminadas');
    add(summary.activated, 'empleado activado', 'empleados activados');
    add(summary.paused, 'empleado pausado', 'empleados pausados');
    add(summary.employeesAdded, 'empleado agregado al roster', 'empleados agregados al roster');
    add(summary.employeesRemoved, 'empleado que ya no aparece', 'empleados que ya no aparecen');
    return parts.length ? parts.join(' · ') : 'Sin cambios de asistencia';
}

function versionDetailText(detail) {
    const prefix = detail.number ? `${detail.number}. ` : '';
    const name = detail.name || detail.saEmployeeId || 'Empleado';
    const bits = [];
    if (detail.types?.includes('employee_added')) bits.push('agregado al roster');
    if (detail.types?.includes('employee_removed')) bits.push('ya no aparece en el roster');
    if (detail.types?.includes('activated')) bits.push('activado');
    if (detail.types?.includes('paused')) bits.push('pausado');
    if (detail.types?.some(type => ['hours_changed', 'attendance_added', 'attendance_removed'].includes(type))) {
        const delta = Number(detail.deltaHours || 0);
        const sign = delta > 0 ? '+' : '';
        bits.push(`${sign}${delta}h · ${detail.beforeHours}h → ${detail.afterHours}h`);
    }
    return `${prefix}${name}${bits.length ? ` · ${bits.join(' · ')}` : ''}`;
}

export class MiniAttendanceImportModal {
    constructor({
        employees = [],
        attendance = {},
        positions = [],
        proposedDate = '',
        regularLimit = 8,
        onContinue = null,
        applyPlan = applyMiniAttendancePlan,
        reactivateEmployee = null,
        aliases = [],
        aliasScope = null,
        aliasStore = null,
        actorUid = null,
        confirmIgnore = null,
        confirmReactivate = null,
        inboxStore = null,
        consolidationStore = null,
        linkedMinis = [],
        onRequestSubmissions = null,
        importMode = 'paste',
        groupingMode = 'day',
        selectedMiniId = null,
        saProjectId = null,
        entityScope = null,
        confirmImportDates = confirmMiniImportDates,
        connectedReviewMode = 'daily',
        guardRevisionesExcel = null,
        getRevisionesAttendance = null,
        allowsRevisionesCrossProject = () => false
    } = {}) {
        this.confirmImportDates = confirmImportDates;
        this.guardRevisionesExcel = guardRevisionesExcel;
        this.getRevisionesAttendance = getRevisionesAttendance;
        this.excelStatus = '';
        this.excelDayNotice = '';
        this.excelLoading = false;
        this.sumRevisionesOvertime = true;
        this.allowsRevisionesCrossProject = allowsRevisionesCrossProject;
        // Keep the persisted key: General chooses the review for both entrances.
        // 'daily' reaches the individual reviewer; 'compare' uses the shared list.
        this.connectedReviewMode = connectedReviewMode === 'compare' ? 'compare' : 'daily';
        this.employees = employees;
        this.attendance = attendance;
        this.positions = positions;
        this.proposedDate = proposedDate;
        this.pendingDate = proposedDate;
        this.regularLimit = regularLimit;
        this.onContinue = onContinue;
        this.applyPlan = applyPlan;
        this.reactivateEmployee = reactivateEmployee || ((id) => defaultReactivateEmployee(id));
        this.confirmReactivate = confirmReactivate;
        this.aliases = aliases;
        this.aliasScope = aliasScope;
        this.aliasStore = aliasStore;
        this.actorUid = actorUid;
        this.confirmIgnore = confirmIgnore;
        this.inboxStore = inboxStore;
        this.consolidationStore = consolidationStore;
        this.linkedMinis = Array.isArray(linkedMinis) ? linkedMinis : [];
        this.onRequestSubmissions = onRequestSubmissions;
        this.importMode = importMode;
        this.groupingMode = groupingMode;
        this.saProjectId = saProjectId;
        this.entityScope = entityScope;
        this.selectedMiniId = selectedMiniId !== null ? selectedMiniId : (this.linkedMinis[0]?.id || this.linkedMinis[0]?.deviceId || '');
        this.connectedDate = proposedDate || '';
        this.connectedRangeStart = proposedDate || '';
        this.connectedRangeEnd = proposedDate || '';
        this.connectedView = 'request';
        this.savedDrafts = [];
        this.selectedDraftIds = new Set();
        this.draftSortMode = 'workDate';
        this.draftStatusFilter = 'all';
        this.completionStatusMessage = '';
        this.reviewStatusPromise = Promise.resolve();
        this.consolidatedResult = null;
        this.consolidationProposal = null;
        this.multiDayResolver = null;
        this.mergeOvertimeIntoNormal = true;
        this.activeConsolidationId = null;
        this.activeConsolidationRecord = null;
        this.resumableConsolidation = null;
        this.consolidationDayIndex = 0;
        this.transportStatusMessage = '';
        this.isFetchingConnected = false;
        this.connectionState = 'idle';
        this.connectionStatusDetail = '';
        this.peerProgress = new Map();
        this.failedMiniTargets = [];
        this.activeAbortController = null;
        this.applyStatus = 'idle';
        this.applyResult = null;
        this.applyError = null;
        this.reviewStep = 'individual';
        this.reviewPageIndex = 0;
        this.automaticReviewKeys = [];
        this.automaticReviewChoices = new Map();
        this.duplicateHourChoices = new Map();
        this.individualReviewKeys = [];
        this.individualReviewMode = 'queue';
        this.hideAssignedEmployees = true;
        this.stage = 'paste';
        this.source = '';
        this.parsed = null;
        this.draft = null;
        this.controlId = nextControlId++;
        this.showDetailedTable = false;
        this.dateCardCollapsed = false;
        this.allocationCardCollapsed = true;
        this.resolvedRowsExpanded = new Map();
        this._modalLayoutSignature = null;
        this._activeMorphCleanup = null;
    }

    mount(host) {
        ensureCss('mini-import');
        if (!(host instanceof HTMLElement)) throw new TypeError('Modal host must be an element');
        this.host = host;
        this.render();
        return this;
    }

    open() {
        const content = document.createElement('div');
        this.modal = new Modal({
            title: 'Importar asistencia desde Mini',
            size: 'large',
            content,
            onClose: () => this.handleModalClosed()
        });
        this.modal.open();
        this.mount(content);
        this._employeeIntakeSubscription=eventBus.on('mini-employee-intake:accepted', async ({peerId,saProjectId,mappings})=>{
            if(!this.host?.isConnected || this.saProjectId!==saProjectId)return;
            if(peerId===TEXT_ATTENDANCE_PEER_ID){if(this.draft)this.linkDraftRowsToAcceptedEmployees(mappings);return;}
            if(!this.multiDayResolver)return;
            this.employees=state.employees;this.positions=state.positions;
            this.multiDayResolver.employees=this.employees;this.multiDayResolver.positions=this.positions;
            for(const item of [...this.multiDayResolver.items]) {
                if(item.saEmployeeId || item.excluded)continue;
                const source=item.sources?.find(s=>attendanceProposalPeerId(s)===peerId);
                const mapping=source&&mappings.find(m=>m.miniLocalId===source.miniLocalId);
                if(!mapping)continue;
                try {this.multiDayResolver.resolveItemIdentity(item.id,mapping.saEmployeeId);await this.rememberConnectedIdentity(item,mapping.saEmployeeId);}catch(error){console.warn('No se pudo actualizar el vínculo del empleado en revisión:',error);}
            }
            if(this.host?.isConnected)this.render();
        });
        return this;
    }

    close() {
        this.modal?.close();
    }

    handleModalClosed() {
        this.clearDayReviewCompletion();
        this._employeeIntakeSubscription?.();this._employeeIntakeSubscription=null;
        if (this.activeAbortController && !this.activeAbortController.signal?.aborted) {
            try { this.activeAbortController.abort(); } catch (_) {}
        }
        if (typeof this._activeMorphCleanup === 'function') {
            try { this._activeMorphCleanup(); } catch (_) {}
        }
        this._activeMorphCleanup = null;
        // Prevent background request settlement from rendering into a closing/detached modal.
        this.host = null;
    }

    analyze() {
        this.parsed = parseMiniAttendanceReport(this.source);
        const suggestedDate = suggestMiniAttendanceDate(this.parsed, this.proposedDate);
        this.draft = createMiniAttendanceDraft({
            parsed: this.parsed,
            employees: this.employees,
            aliases: this.aliases,
            aliasScope: this.aliasScope,
            proposedDate: suggestedDate,
            regularLimit: this.regularLimit
        });
        this.pendingDate = suggestedDate;
        this.duplicateHourChoices.clear();
        this.stage = 'setup';
        this.dateCardCollapsed = Boolean(this.draft.confirmedDate);
        this.allocationCardCollapsed = true;
        this.render();
    }

    confirmDate() {
        this.draft = confirmMiniAttendanceDraftDate(this.draft, this.pendingDate);
        if (this.draft.confirmedDate && this.draft.dateBlockers.length === 0) {
            this.dateCardCollapsed = true;
            const dateCard = this.host?.querySelector('[data-mini-date-card]');
            if (dateCard) {
                const titleWrap = dateCard.querySelector('.mini-import-substep-title-wrap');
                if (titleWrap) {
                    let dateBadge = titleWrap.querySelector('.mini-import-substep-badge');
                    if (!dateBadge) {
                        dateBadge = element('span', null, { className: 'mini-import-substep-badge is-confirmed' });
                        titleWrap.append(dateBadge);
                    }
                    dateBadge.className = 'mini-import-substep-badge is-confirmed';
                    dateBadge.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px"><polyline points="20 6 9 17 4 12"/></svg>${displayDate(this.draft.confirmedDate)}`;
                }
                dateCard.classList.remove('is-active');
                dateCard.classList.add('is-collapsed');

                const blockers = dateCard.querySelector('[data-mini-date-blockers]');
                if (blockers) blockers.textContent = '';

                const summaryDate = this.host.querySelector('[data-mini-summary-date]');
                if (summaryDate) summaryDate.textContent = displayDate(this.draft.confirmedDate);

                const continueBtn = this.host.querySelector('[data-mini-action="continue"]');
                if (continueBtn) continueBtn.disabled = !this.canContinue();

                const helpText = this.host.querySelector('[data-mini-continue-help]');
                if (helpText) {
                    helpText.textContent = this.canContinue()
                        ? 'La preparación está completa. Haz clic para avanzar a la conciliación.'
                        : 'Confirma la fecha y corrige las advertencias antes de continuar.';
                }
                return;
            }
        }
        this.render();
    }

    setAllocationMode(mode) {
        this.draft = setMiniAttendanceAllocationMode(this.draft, mode);
        // Decisions refer to the old hour distribution and cannot be carried over.
        this.conflictPlan = null;
        this.duplicateHourChoices.clear();
        this.resetApplyState();
        this.render();
    }

    resetApplyState() {
        this.applyStatus = 'idle';
        this.applyResult = null;
        this.applyError = null;
    }

    rebuildConflictPlan() {
        const previous = this.conflictPlan;
        // Copia plana: un registro congelado detrás del proxy de AppState
        // rompe los invariantes del Proxy al clonarlo (ver consolidateSelectedDrafts).
        const excel = this.connectedReview?.consolidation.fromRevisionesExcel;
        let next = createMiniAttendanceConflictPlan(this.draft, toRaw(this.attendance), {
            positions: toRaw(this.positions),
            canKeepIdenticalRevisiones: excel ? record => entityInScope(record, this.entityScope) : null,
            normalizeEqualRevisiones: !!excel,
            revisionesForceApprovals: excel ? this.connectedReview.forceApprovals : null,
            revisionesScope: excel ? this.entityScope : null
        });
        if (previous?.rows?.length) {
            next.rows.forEach((row, rowIndex) => {
                const reviewed = previous.rows.find(candidate =>
                    candidate.key === row.key &&
                    candidate.employeeId === row.employeeId &&
                    candidate.sourceIndexes.length === row.sourceIndexes.length &&
                    candidate.sourceIndexes.every(index => row.sourceIndexes.includes(index))
                );
                if (!reviewed?.decision?.acknowledged || reviewed.autoNormalizedEqualTotal ||
                    Boolean(reviewed.forcedWorksite) !== Boolean(row.forcedWorksite)) return;
                next = reviewMiniAttendanceConflict(next, rowIndex, {
                    action: reviewed.decision.action,
                    acknowledged: true,
                    positionAllocations: reviewed.positionAllocations,
                    manualBase: reviewed.decision.manualBase,
                    collapseAcknowledged:
                        reviewed.decision.collapseAcknowledged === true
                });
            });
        }
        this.conflictPlan = next;
    }

    startReview() {
        if (!this.canContinue()) return;
        this.summaryEditingKey = null;
        this.resetApplyState();
        this.stage = 'review';
        this.reviewPageIndex = 0;
        this.rebuildConflictPlan();
        const view = this.buildReviewView();
        const safeIndexes = new Set(view.safeBulkSourceIndexes);
        const automaticItems = view.items.filter(item =>
            item.sourceIndexes.length > 0 &&
            item.sourceIndexes.every(sourceIndex => safeIndexes.has(sourceIndex))
        );
        this.automaticReviewKeys = automaticItems.map(item => this.reviewItemKey(item));
        this.automaticReviewChoices = new Map(
            this.automaticReviewKeys.map(key => [key, 'accept'])
        );
        this.reviewStep = 'automatic';
        this.individualReviewKeys = [];
        if (this.connectedReview?.consolidation.fromRevisionesExcel &&
            this.conflictPlan.rows.every(row => row.keptIdentical || row.autoNormalizedEqualTotal) &&
            !this.conflictPlan.hasBlockingIssues) {
            this.showFinalSummary();
            return;
        }
        if (typeof this.onContinue === 'function') this.onContinue(this.draft);
        if (!this.connectedReview && this.importMode === 'paste' && this.connectedReviewMode === 'compare') {
            this.beginTextComparison();
            return;
        }
        this.render();
    }

    beginTextComparison() {
        // Share the P2P list while preserving the text draft and its validations.
        // No P2P inbox records are synthesized for pasted attendance.
        this.buildReviewView().items.filter(item =>
            item.sourceIndexes.length === 1 && !item.probableDuplicate && !item.isInactive &&
            item.employee && this.draft.rows[item.sourceIndexes[0]].match.requiresConfirmation !== true
        ).forEach(item => {
            item.sourceIndexes.forEach(sourceIndex => {
                this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, { approved: true });
            });
        });
        this.rebuildConflictPlan();
        this.automaticReviewItems().filter(item => item.readyReason?.type === 'hours_equal').forEach(item => {
            const rowIndex = this.conflictPlan.rows.findIndex(row =>
                row.sourceIndexes.some(index => item.sourceIndexes.includes(index)));
            this.conflictPlan = reviewMiniAttendanceConflict(this.conflictPlan, rowIndex, {
                action: 'keep_existing', acknowledged: true
            });
        });
        this.textComparison = new MiniTextComparisonAdapter(this);
        this.multiDayResolver = this.textComparison;
        this.connectedView = 'sa-comparison';
        this.consolidationDayIndex = 0;
        this.clearResolvedRowsExpansion();
        this.render();
    }

    leaveTextComparison() {
        this.textComparison = null;
        this.multiDayResolver = null;
        this.stage = 'setup';
        this.render();
    }

    canContinue() {
        return Boolean(this.draft?.confirmedDate) &&
            this.draft.sourceBlockers.length === 0 &&
            (this.draft.rows.length > 0 || !!this.connectedReview?.consolidation.fromRevisionesExcel) &&
            this.draft.rows.every(row => row.sourceRow.errors.length === 0);
    }

    captureStructuralFocus() {
        if (!this.host || typeof document === 'undefined') return null;
        const active = document.activeElement;
        if (!active || active === document.body || !this.host.contains(active)) return null;
        return {
            id: active.id || '',
            miniAction: active.dataset?.miniAction || '',
            miniMode: active.dataset?.miniMode || '',
            miniGrouping: active.dataset?.miniGrouping || '',
            miniDraftCheckbox: active.dataset?.miniDraftCheckbox || ''
        };
    }

    restoreStructuralFocus(reference) {
        if (!reference || !this.host) return;
        const candidates = Array.from(this.host.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ));
        let target = null;
        if (reference.id) target = this.host.querySelector(`#${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(reference.id) : reference.id}`);
        if (!target && reference.miniAction) target = candidates.find(el => el.dataset?.miniAction === reference.miniAction);
        if (!target && reference.miniMode) target = candidates.find(el => el.dataset?.miniMode === reference.miniMode);
        if (!target && reference.miniGrouping) target = candidates.find(el => el.dataset?.miniGrouping === reference.miniGrouping);
        if (!target && reference.miniDraftCheckbox) target = candidates.find(el => el.dataset?.miniDraftCheckbox === reference.miniDraftCheckbox);
        if (!target) target = candidates[0] || this.modal?.element?.querySelector('[data-modal-container]');
        try { target?.focus?.({ preventScroll: true }); } catch (_) { try { target?.focus?.(); } catch (_) {} }
    }

    modalLayoutSignature() {
        return [
            this.stage,
            this.stage === 'paste' ? this.importMode : '',
            this.stage === 'paste' && this.importMode === 'connected' ? this.connectedView : '',
            this.showDetailedTable ? 'detail' : 'summary',
            this.consolidatedResult ? 'consolidated' : 'plain'
        ].join('|');
    }

    prefersReducedMotion() {
        try {
            return Boolean(
                typeof window !== 'undefined' &&
                typeof window.matchMedia === 'function' &&
                window.matchMedia('(prefers-reduced-motion: reduce)')?.matches
            );
        } catch (_) {
            return false;
        }
    }

    prepareModalMorph(nextSignature) {
        const previousSignature = this._modalLayoutSignature;
        this._modalLayoutSignature = nextSignature;
        const shell = this.modal?.element?.querySelector('[data-modal-container]');
        if (!shell || !previousSignature || previousSignature === nextSignature || this.prefersReducedMotion()) {
            return null;
        }
        if (typeof shell.getBoundingClientRect !== 'function') return null;
        const rect = shell.getBoundingClientRect();
        if (!(rect.width > 0) || !(rect.height > 0)) return null;

        if (typeof this._activeMorphCleanup === 'function') this._activeMorphCleanup();

        const snapshot = {
            shell,
            fromWidth: Math.round(rect.width),
            fromHeight: Math.round(rect.height),
            transition: shell.style.transition,
            overflow: shell.style.overflow,
            width: shell.style.width,
            height: shell.style.height
        };
        shell.style.transition = 'none';
        shell.style.width = `${snapshot.fromWidth}px`;
        shell.style.height = `${snapshot.fromHeight}px`;
        shell.style.overflow = 'hidden';
        return snapshot;
    }

    finishModalMorph(snapshot, contentRoot) {
        if (!snapshot) return;
        const { shell } = snapshot;
        shell.style.transition = 'none';
        shell.style.width = '';
        shell.style.height = '';
        const targetRect = shell.getBoundingClientRect();
        const toWidth = Math.round(targetRect.width);
        const toHeight = Math.round(targetRect.height);

        const restore = () => {
            shell.style.transition = snapshot.transition;
            shell.style.overflow = snapshot.overflow;
            shell.style.width = snapshot.width;
            shell.style.height = snapshot.height;
            contentRoot?.classList.remove('is-morph-entering');
            this._activeMorphCleanup = null;
        };

        if (!(toWidth > 0) || !(toHeight > 0) ||
            (toWidth === snapshot.fromWidth && toHeight === snapshot.fromHeight)) {
            restore();
            return;
        }

        shell.style.width = `${snapshot.fromWidth}px`;
        shell.style.height = `${snapshot.fromHeight}px`;
        shell.style.overflow = 'hidden';
        contentRoot?.classList.add('is-morph-entering');
        void shell.offsetHeight;

        const duration = 260;
        let timeoutId = null;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            if (timeoutId !== null) clearTimeout(timeoutId);
            shell.removeEventListener?.('transitionend', onTransitionEnd);
            restore();
        };
        const onTransitionEnd = (event) => {
            if (event?.target === shell && (event.propertyName === 'width' || event.propertyName === 'height')) {
                finish();
            }
        };
        this._activeMorphCleanup = finish;
        shell.addEventListener?.('transitionend', onTransitionEnd);
        timeoutId = setTimeout(finish, duration + 40);

        const start = () => {
            shell.style.transition = `width ${duration}ms cubic-bezier(.2,.8,.2,1), height ${duration}ms cubic-bezier(.2,.8,.2,1)`;
            shell.style.width = `${toWidth}px`;
            shell.style.height = `${toHeight}px`;
        };
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(start);
        } else {
            start();
        }
    }

    syncModalLayout() {
        const shell = this.modal?.element?.querySelector('[data-modal-container]');
        const reviewing = this.stage === 'review';
        shell?.classList.add('mini-attendance-review-shell');
        shell?.classList.toggle('is-detailed-table', reviewing && this.showDetailedTable);
        this.modal?.element?.classList.add('mini-attendance-review-overlay');
        if (this.modal?.element) {
            this.modal.element.scrollLeft = 0;
            if (reviewing) this.modal.element.scrollTop = 0;
        }
        if (this.host) this.host.scrollLeft = 0;
        if (shell) shell.scrollLeft = 0;
    }

    render() {
        this.clearDayReviewCompletion();
        if (!this.host) return;
        const focusReference = this.captureStructuralFocus();
        const morphSnapshot = this.prepareModalMorph(this.modalLayoutSignature());
        this.syncModalLayout();
        const root = element('section', null, {
            className: 'mini-attendance-import',
            dataset: { miniStage: this.stage },
            'aria-live': 'polite'
        });
        const content = this.textComparison && this.stage === 'review' && this.reviewStep === 'automatic'
            ? this.renderConnected()
            : this.stage === 'paste'
            ? (this.importMode === 'connected' ? this.renderConnected()
                : this.importMode === 'document' ? this.renderDocument() : this.renderPaste())
            : this.stage === 'excel-dates' ? this.renderRevisionesDateSelection()
            : this.stage === 'setup' ? this.renderSetup() : this.renderReview();
        if (this.isCrossProjectRevisiones()) {
            const { sourceProjectId, saProjectId } = this.connectedReview.consolidation;
            root.append(element('p',
                `El Excel es de otra obra (${sourceProjectId}). Al confirmar, las horas se guardarán en la obra abierta (${saProjectId}).`,
                { className: 'mini-import-test-banner', role: 'status' }));
        }
        root.append(content);
        this.host.replaceChildren(root);
        this.host.scrollLeft = 0;
        if (morphSnapshot) this.restoreStructuralFocus(focusReference);
        this.finishModalMorph(morphSnapshot, root);
    }

    async setImportMode(mode) {
        if (this.excelLoading || !['paste', 'document', 'connected'].includes(mode)) return;
        this.importMode = mode;
        if (mode === 'connected') {
            this.connectedView = 'request';
            if (this.inboxStore) {
                try {
                    this.savedDrafts = await this.inboxStore.list(
                        this.saProjectId ? { saProjectId: this.saProjectId } : null
                    );
                } catch (err) {
                    console.warn('Error loading inbox drafts:', err);
                }
            }
        }
        this.render();
    }

    openConnectedRequest() {
        this.connectedView = 'request';
        this.render();
    }

    async openConnectedInbox() {
        // Switch immediately so the modal morphs as one continuous object; refresh
        // the persisted inbox in-place when IndexedDB resolves.
        this.connectedView = 'inbox';
        this.render();
        if (this.inboxStore) {
            try {
                this.savedDrafts = await this.inboxStore.list(
                    this.saProjectId ? { saProjectId: this.saProjectId } : null
                );
            } catch (err) {
                console.warn('Error loading inbox drafts:', err);
            }
        }
        await this.loadResumableConsolidation();
        if (this.host && this.connectedView === 'inbox') this.render();
    }

    async loadResumableConsolidation() {
        if (!this.consolidationStore || !this.saProjectId) {
            this.resumableConsolidation = null;
            return null;
        }
        try {
            const records = await this.consolidationStore.list({ saProjectId: this.saProjectId });
            this.resumableConsolidation = records.find(record => record.status !== 'incorporated' && record.status !== 'discarded') || null;
            return this.resumableConsolidation;
        } catch (error) {
            console.warn('No se pudo cargar la consolidación pendiente:', error);
            this.resumableConsolidation = null;
            return null;
        }
    }

    _newConsolidationId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return `mini-consolidation-${crypto.randomUUID()}`;
        }
        return `mini-consolidation-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }

    getSelectedSourceDrafts() {
        return this.savedDrafts.filter(draft =>
            this.selectedDraftIds.has(draft.submissionId) &&
            !isIncorporatedDraft(draft) &&
            draftIsActionableRevision(draft)
        );
    }

    async persistMiniProgress() {
        if (!this.consolidationStore || !this.multiDayResolver || this.multiDayResolver.stage !== 'mini' || !this.activeConsolidationId) return null;
        const snapshot = this.multiDayResolver.getMiniProgressSnapshot();
        this.activeConsolidationRecord = await this.consolidationStore.saveProgress({
            consolidationId: this.activeConsolidationId,
            snapshot,
            sourceDrafts: this.getSelectedSourceDrafts(),
            revision: this.activeConsolidationRecord?.revision || 1
        });
        this.resumableConsolidation = this.activeConsolidationRecord;
        return this.activeConsolidationRecord;
    }

    async completeMiniDay(date) {
        if (!this.multiDayResolver || this.multiDayResolver.stage !== 'mini') return;
        this.multiDayResolver.completeMiniDay(date);
        await this.persistMiniProgress();
        const dates = this.multiDayResolver.workDates || [];
        const nextIndex = dates.findIndex((workDate, index) => index > this.consolidationDayIndex && this.multiDayResolver.getDayState(workDate)?.status !== 'mini_day_completed');
        if (nextIndex >= 0) this.consolidationDayIndex = nextIndex;
        else if (this.consolidationDayIndex < dates.length - 1) this.consolidationDayIndex += 1;
        this.render();
    }

    async leaveMiniDayPendingAndContinue() {
        if (!this.multiDayResolver || this.multiDayResolver.stage !== 'mini') return;
        await this.persistMiniProgress();
        const dates = this.multiDayResolver.workDates || [];
        if (this.consolidationDayIndex < dates.length - 1) this.consolidationDayIndex += 1;
        this.render();
    }

    async createMiniConsolidatedDraft() {
        if (!this.multiDayResolver || this.multiDayResolver.stage !== 'mini' || !this.activeConsolidationId) return;
        const revision = this.activeConsolidationRecord?.revision || 1;
        const draft = this.multiDayResolver.buildMiniConsolidatedDraft({
            consolidationId: this.activeConsolidationId,
            revision,
            now: Date.now()
        });
        this.activeConsolidationRecord = this.consolidationStore
            ? await this.consolidationStore.saveConsolidated(draft, { sourceDrafts: this.getSelectedSourceDrafts() })
            : draft;
        if (this.consolidationStore) {
            this.activeConsolidationRecord = await this.consolidationStore.updateStatus(
                draft.saProjectId,
                draft.consolidationId,
                'comparing_sa'
            );
        }
        this.consolidatedResult = draft;
        this.resumableConsolidation = this.activeConsolidationRecord;
        this.clearResolvedRowsExpansion();
        if (this.connectedReviewMode === 'compare') {
            this.beginSaComparison(draft);
            return;
        }
        this.beginConnectedDayReview(draft, { appliedDates: [] });
    }

    /**
     * Vista «Comparar con SA» (elegida en Ajustes): todos los días del
     * consolidado en una sola pantalla, con Mini vs actual por empleado.
     */
    beginSaComparison(consolidation) {
        const employeesSnapshot = toRaw(this.employees);
        const attendanceSnapshot = toRaw(this.attendance);
        this.connectedReview = null;
        this.consolidationProposal = buildConsolidationProposal(consolidation, {
            employees: employeesSnapshot,
            attendance: attendanceSnapshot
        });
        this.multiDayResolver = createMultiDayAttendanceResolver({
            consolidation,
            employees: employeesSnapshot,
            attendance: attendanceSnapshot,
            positions: toRaw(this.positions),
            saProjectId: this.saProjectId,
            entityScope: this.entityScope ? toRaw(this.entityScope) : null,
            regularLimit: this.regularLimit,
            applyPlan: this.applyPlan,
            mergeOvertimeIntoNormal: this.mergeOvertimeIntoNormal,
            stage: 'sa'
        });
        this.connectedView = 'sa-comparison';
        this.consolidationDayIndex = 0;
        this.clearResolvedRowsExpansion();
        this.render();
    }

    /**
     * Tras consolidar los Minis, cada día pasa por la misma conciliación con SA
     * que el texto pegado (automáticas → pendientes → resumen → aplicar). Un
     * solo camino para comparar con SA en los dos modos de importación.
     */
    beginConnectedDayReview(consolidation, { appliedDates = [] } = {}) {
        const dates = [...new Set((consolidation?.items || [])
            .filter(item => item && !item.excluded && item.workDate)
            .map(item => item.workDate))].sort();
        const applied = new Set(appliedDates);
        this.multiDayResolver = null;
        this.connectedView = 'day-review';
        this.connectedReview = {
            consolidation,
            dates,
            appliedDates: applied,
            skippedDates: new Set(),
            index: Math.max(0, dates.findIndex(date => !applied.has(date)))
        };
        if (dates.length && dates.every(date => applied.has(date))) this.connectedReview.index = dates.length - 1;
        this.loadConnectedReviewDay();
    }

    async openRevisionesExcel(file) {
        if (!this.host || this.excelLoading || !this.guardRevisionesExcel || !file ||
            this.stage !== 'paste' || this.importMode !== 'document') return;
        const host = this.host;
        const sumRevisionesOvertime = this.sumRevisionesOvertime;
        this.excelLoading = true;
        this.excelDayNotice = '';
        this.excelStatus = 'Leyendo el Excel de Revisiones…';
        this.render();
        try {
            if (!/\.xlsx$/i.test(file.name) || file.size < 1 || file.size > 5 * 1024 * 1024) {
                throw new Error('Selecciona un archivo .xlsx de Revisiones de hasta 5 MB.');
            }
            await ensureExcelJSLoaded();
            const workbook = new globalThis.ExcelJS.Workbook();
            const bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(reader.error);
                reader.readAsArrayBuffer(file);
            });
            await workbook.xlsx.load(bytes);
            const consolidation = readRevisionesAttendanceWorkbook(workbook, this.saProjectId, {
                allowCrossProject: this.allowsRevisionesCrossProject()
            });
            const dates = consolidation.dates || [...new Set(consolidation.items.map(item => item.workDate))].sort();
            const scoped = await this.guardRevisionesExcel({ dates, load: true });
            if (this.host !== host || this.stage !== 'paste' || this.importMode !== 'document') return;
            this.assertCrossProjectRevisionesEnabled(consolidation);
            this.excelOriginalRoster = { employees: this.employees, positions: this.positions };
            this.employees = scoped.employees;
            this.positions = scoped.positions;
            if (this.revisionesAliasSave) await this.revisionesAliasSave;
            const identityOverrides = await this.loadRevisionesIdentityOverrides(consolidation);
            if (this.host !== host || this.stage !== 'paste' || this.importMode !== 'document') return;
            this.assertCrossProjectRevisionesEnabled(consolidation);
            this.excelStatus = '';
            this.prepareRevisionesDateSelection({ ...consolidation, sumRevisionesOvertime }, scoped.closedDates || [], identityOverrides);
        } catch (error) {
            if (this.host === host) this.excelStatus = error?.message || 'No se pudo leer el Excel de Revisiones.';
        } finally {
            this.excelLoading = false;
            if (this.host === host) {
                this.render();
                if (this.stage === 'paste') this.host.querySelector('[data-mini-action="choose-excel"]')?.focus();
            }
        }
    }

    prepareRevisionesDateSelection(consolidation, closedDates = [], identityOverrides = new Map()) {
        if (this.getRevisionesAttendance) this.attendance = this.getRevisionesAttendance();
        const employees = toRaw(this.employees), positions = toRaw(this.positions);
        const attendance = toRaw(this.attendance);
        const byDate = new Map();
        for (const item of consolidation.items) {
            if (!byDate.has(item.workDate)) byDate.set(item.workDate, []);
            byDate.get(item.workDate).push(item);
        }
        const dates = consolidation.dates || [...byDate.keys()].sort();
        const closed = new Set(closedDates);
        const overview = dates.map(date => {
            const dayItems = this.getRevisionesDayItems({consolidation: {...consolidation, items: byDate.get(date) || []}, identityOverrides}, date);
            if (!dayItems.length) return null;
            const draft = createMiniAttendanceDraftFromConsolidatedDay({
                date, items: dayItems, employees, attendance, regularLimit: this.regularLimit,
                preserveHourSplit: true, sumRevisionesOvertime: consolidation.sumRevisionesOvertime === true
            });
            const plan = createMiniAttendanceConflictPlan(draft, attendance, {
                positions, canKeepIdenticalRevisiones: record => entityInScope(record, this.entityScope),
                normalizeEqualRevisiones: true
            });
            const view = buildMiniAttendanceReviewViewModel({ draft, conflictPlan: plan, employees, positions });
            const safe = new Set(view.safeBulkSourceIndexes);
            const equal = plan.rows.filter(row => row.keptIdentical).length;
            const blockedRows = this.describeRevisionesForeignRows(plan, employees);
            const blocked = blockedRows.length;
            const conflicts = plan.rows.filter(row => !row.keptIdentical && !row.autoNormalizedEqualTotal &&
                (row.foreignExisting || !row.sourceIndexes.every(index => safe.has(index)))).length;
            return { date, count: plan.rows.length, equal, blocked, blockedRows, conflicts, blankConflicts: dayItems.filter(item => item.sourceBlank).length, closed: closed.has(date),
                identical: !plan.hasBlockingIssues && plan.rows.every(row => row.keptIdentical) };
        }).filter(Boolean);
        this.connectedReview = { consolidation, dates:overview.map(day=>day.date), overview, appliedDates: new Set(), skippedDates: new Set(),
            selectedDates: new Set(overview.filter(day => !day.identical && !day.closed).map(day => day.date)),
            identityOverrides, durableIdentityOverrides: new Set(identityOverrides.keys()), expandedDiagnostics: new Set(), index: 0 };
        this.stage = 'excel-dates';
        this.render();
    }

    renderRevisionesDateSelection() {
        const section = element('section', null, { className: 'mini-import-excel-dates' });
        const review = this.connectedReview;
        section.append(renderTopbar(2, 4, 'Importar asistencia desde Mini', 'Excel de Revisiones · Selección de fechas', 'FECHAS', () => this.close()));
        const content = element('div', null, { className: 'mini-import-content-gutter' });
        const overview = review.overview;
        const selected = review.selectedDates;
        const equal = overview.filter(day => day.identical).length;
        const attention = overview.filter(day => day.conflicts || day.closed).length;
        content.append(element('h3', '¿Qué días quieres importar?'),
            element('p', 'Comparamos las jornadas del archivo con SA. Los días iguales quedan desmarcados; los que tienen cambios se seleccionan. Un 0, null o vacío requiere revisión si SA tiene horas. Los vacíos pueden ser ausencias sin marca o jornadas aún pendientes; solo se registra ausencia si eliges hacerlo. Las celdas sin horas en SA no generan escrituras.', { className: 'mini-import-help' }));
        const stats = element('div', null, { className: 'mini-import-summary-cards' });
        for (const [label, value] of [['En el Excel', overview.length], ['Coinciden', equal], ['Con cambios', overview.length-equal], ['Requieren atención', attention]]) {
            const card = element('div'); card.append(element('span', label), element('strong', String(value))); stats.append(card);
        }
        content.append(stats);
        const toolbar = element('div', null, { className: 'mini-import-excel-date-toolbar' });
        const choices = [
            ['Solo con cambios', 'excel-select-changes', day => !day.identical && !day.closed],
            ['Seleccionar todos', 'excel-select-all', day => !day.closed],
            ['Deseleccionar todos', 'excel-select-none', () => false]
        ];
        for (const [label, action, filter] of choices) {
            const button = actionButton(label, action); button.classList.add('mini-import-action-secondary');
            button.addEventListener('click', () => { review.selectedDates = new Set(overview.filter(filter).map(day => day.date)); this.render(); });
            toolbar.append(button);
        }
        content.append(toolbar);
        const list = element('div', null, { className: 'mini-import-excel-date-list' });
        for (const day of overview) {
            const row = element('label', null, { className: 'mini-import-excel-date-row', dataset: { miniExcelDateRow: day.date } });
            const checkbox = element('input', null, { type: 'checkbox', id: 'mini-excel-date-' + day.date,
                checked: selected.has(day.date), disabled: day.closed, dataset: { miniExcelDate: day.date } });
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) selected.add(day.date); else selected.delete(day.date);
                const scrollTop = content.scrollTop;
                this.render();
                const nextContent = this.host?.querySelector('.mini-import-excel-dates > .mini-import-content-gutter');
                if (nextContent) nextContent.scrollTop = scrollTop;
                this.host?.querySelector('#mini-excel-date-' + day.date)?.focus({ preventScroll: true });
            });
            const copy = element('span', null, { className: 'mini-import-excel-date-copy' });
            copy.append(element('strong', displayDate(day.date)), element('small',
                day.count + ' jornadas · ' + day.equal + ' iguales' + (day.conflicts ? ' · ' + day.conflicts + ' por revisar' : '') +
                (day.blocked ? ' · ' + day.blocked + ' de otra obra' : '') + (day.blankConflicts ? ' · ' + day.blankConflicts + ' sin marca en Excel' : '')));
            const status = day.closed ? 'Nómina cerrada' : day.identical ? 'Coincide' : day.conflicts ? 'Revisar' : 'Con cambios';
            const badge = element('span', status, { className: 'mini-import-status-badge ' + (day.closed || day.conflicts ? 'is-warning' : day.identical ? 'is-resolved' : 'is-caution') });
            row.append(checkbox, copy, badge);
            const entry = element('div', null, { className: 'mini-import-excel-date-entry' });
            entry.append(row);
            if (day.blockedRows.length) {
                const labels = day.blockedRows.slice(0, 3).map(item => item.label).join(', ');
                const details = element('details', null, { className: 'mini-import-excel-diagnostics',
                    open: review.expandedDiagnostics.has(day.date) });
                details.append(element('summary', 'Otra obra: ' + labels + (day.blockedRows.length > 3 ? ' y ' + (day.blockedRows.length - 3) + ' más' : '') + ' · Ver detalle'));
                details.addEventListener('toggle', () => {
                    if (details.open) review.expandedDiagnostics.add(day.date);
                    else review.expandedDiagnostics.delete(day.date);
                });
                details.append(this.renderRevisionesForeignDetails(day.blockedRows, day.date));
                entry.append(details);
            }
            list.append(entry);
        }
        content.append(list);
        const footer = element('div', null, { className: 'mini-import-footer mini-import-excel-footer' });
        footer.append(element('p', selected.size + ' de ' + overview.length + ' días seleccionados. Los demás no se modificarán.', { className: 'mini-import-help', role: 'status' }));
        const actions = element('div', null, { className: 'mini-import-excel-footer-actions' });
        const back = actionButton('Volver', 'excel-dates-back'); back.classList.add('mini-import-action-secondary');
        back.addEventListener('click', () => this.closeRevisionesExcel());
        const go = actionButton(selected.size ? 'Revisar ' + selected.size + (selected.size === 1 ? ' día' : ' días') : 'Finalizar sin importar', 'excel-dates-continue');
        go.classList.add('mini-import-action-primary');
        go.addEventListener('click', () => this.startSelectedRevisionesDates());
        actions.append(back, go); footer.append(actions); section.append(content, footer);
        return section;
    }

    startSelectedRevisionesDates() {
        const review = this.connectedReview;
        if (this.stage !== 'excel-dates' || !review?.overview) return;
        const dates = review.overview.filter(day => review.selectedDates.has(day.date) && !day.closed).map(day => day.date);
        try { this.assertCrossProjectRevisionesEnabled(review.consolidation); }
        catch (error) { this.closeRevisionesExcel(error.message); return; }
        review.unselectedDates = review.overview.filter(day => !dates.includes(day.date) && (!day.identical || day.closed)).map(day => day.date);
        review.identicalDates = review.overview.filter(day => !dates.includes(day.date) && day.identical && !day.closed).map(day => day.date);
        review.dates = dates;
        review.index = 0;
        this.connectedView = 'day-review';
        if (!dates.length) { this.completeConnectedDayReview(); return; }
        this.loadConnectedReviewDay();
        this.resetReviewViewport();
    }

    deferRevisionesDay() {
        const review = this.connectedReview;
        const date = this.connectedReviewDate();
        if (!review?.consolidation.fromRevisionesExcel || !date ||
            ['pending', 'success'].includes(this.applyStatus) || this.confirmingImportDates) return;
        review.deferredDates ??= new Set();
        review.deferredDates.add(date);
        this.excelDayNotice = displayDate(date) + ': día dejado pendiente, sin modificar SA.';
        if (this.connectedReviewRemainingDates().length) this.nextConnectedReviewDay();
        else this.completeConnectedDayReview();
        this.resetReviewViewport();
    }

    closeRevisionesExcel(message = '') {
        this.summaryEditingKey = null;
        this.connectedReview = null;
        this.stage = 'paste';
        this.draft = null;
        this.conflictPlan = null;
        this.resetApplyState();
        this.excelStatus = message;
        this.excelDayNotice = '';
        if (this.getRevisionesAttendance) this.attendance = this.getRevisionesAttendance();
        if (this.excelOriginalRoster) {
            Object.assign(this, this.excelOriginalRoster);
            this.excelOriginalRoster = null;
        }
        this.render();
    }

    isCrossProjectRevisiones(consolidation = this.connectedReview?.consolidation) {
        return !!consolidation?.fromRevisionesExcel && consolidation.sourceProjectId !== consolidation.saProjectId;
    }

    assertCrossProjectRevisionesEnabled(consolidation) {
        if (this.isCrossProjectRevisiones(consolidation) && !this.allowsRevisionesCrossProject()) {
            throw new Error('El permiso de prueba para Excel de otra obra está apagado. No se guardó este día.');
        }
    }

    reviewSourceLabel() {
        return this.connectedReview?.consolidation.fromRevisionesExcel ? 'Revisiones' : 'Mini';
    }

    connectedReviewDate() {
        const review = this.connectedReview;
        return review ? review.dates[review.index] || null : null;
    }

    revisionesAliasScope(consolidation, sourceId) {
        if (!this.aliasScope?.ownerUid || !this.entityScope?.enabled ||
            this.entityScope.projectId !== this.saProjectId || consolidation?.saProjectId !== this.saProjectId ||
            !consolidation?.fromRevisionesExcel || (this.isCrossProjectRevisiones(consolidation) && !this.allowsRevisionesCrossProject())) return null;
        // Account + destination worksite + originating worksite + stable employee ID.
        // A test-copy link is remembered only for that exact pair, never in production or WhatsApp.
        return { ownerUid: this.aliasScope.ownerUid, siteId: this.saProjectId,
            sourceId: JSON.stringify(['revisiones-excel', consolidation.sourceProjectId, sourceId]) };
    }

    revisionesTargetEligible(employeeId) {
        return this.employees.some(employee => employee.id === employeeId &&
            isMiniAttendanceEmployeeEligible(employee) && entityInScope(employee, this.entityScope));
    }

    async loadRevisionesIdentityOverrides(consolidation) {
        const overrides = new Map();
        if (!this.aliasStore || !this.revisionesAliasScope(consolidation, '')) return overrides;
        const unique = new Map([...(consolidation.roster || []), ...consolidation.items].map(item => [item.saEmployeeId, item]));
        const missing = [...unique.values()];
        // Bound concurrent IndexedDB lookups even on a large roster.
        for (let i = 0; i < missing.length; i += 32) {
            await Promise.all(missing.slice(i, i + 32).map(async item => {
                try {
                    const result = await this.aliasStore.lookup({
                        scope: this.revisionesAliasScope(consolidation, item.saEmployeeId),
                        rawNumber: item.displayNumber, rawName: item.displayName, employees: this.employees
                    });
                    if (result.status === 'remembered' && this.revisionesTargetEligible(result.employee?.id)) {
                        overrides.set(item.saEmployeeId, result.employee.id);
                    }
                } catch (error) { console.warn('No se pudo leer una asociación de Revisiones:', error); }
            }));
        }
        // Independent source employees must not silently become the same SA employee.
        // Reject all conflicting remembered overrides, leaving those rows to review.
        const targets = new Map();
        for (const id of unique.keys()) {
            const target = overrides.get(id) || id;
            if (!targets.has(target)) targets.set(target, []);
            targets.get(target).push(id);
        }
        for (const ids of targets.values()) if (ids.length > 1) ids.forEach(id => overrides.delete(id));
        // Even if two overrides form a chain, the original IDs remain reserved.
        for (const [id, target] of overrides) if (target !== id && unique.has(target)) overrides.delete(id);
        return overrides;
    }

    getRevisionesDayItems(review, date = null) {
        const items = review.consolidation.items || [];
        if (!review.consolidation.fromRevisionesExcel) return items;
        const original = date ? items.filter(item => item.workDate === date) : items;
        const targetFor = sourceId => {
            const target = review.identityOverrides?.get(sourceId);
            return target && this.revisionesTargetEligible(target) ? target : sourceId;
        };
        const mapped = original.map(item => ({ ...item, saEmployeeId:targetFor(item.saEmployeeId) }));
        if (!date || !review.consolidation.roster) return mapped;
        const reported = new Set(original.map(item => item.saEmployeeId));
        const usedTargets = new Set(mapped.map(item => item.saEmployeeId));
        const roster = review.consolidation.roster;
        const employeesById = new Map(this.employees.map(employee => [employee.id,employee]));
        // A blank does not certify absence. Only compare it with a live, positive
        // SA jornada for a confidently linked roster ID, never guess from names.
        for (const source of roster) {
            const target = targetFor(source.saEmployeeId);
            const employee = employeesById.get(target);
            if (reported.has(source.saEmployeeId) || usedTargets.has(target) ||
                !employee || employee.deletedAt != null || !entityInScope(employee,this.entityScope)) continue;
            const existing = this.attendance[`${target}-${date}`];
            if (!existing || existing.deletedAt != null ||
                getMiniAttendanceExistingHours({record:existing,breakdown:existing.positionHours || []}).totalHours <= 0) continue;
            mapped.push({...source, id:JSON.stringify([source.saEmployeeId,date]), workDate:date,
                saEmployeeId:target, sourceEmployeeId:source.saEmployeeId, sourceBlank:true,
                normalHours:0,overtimeHours:0,sources:[]});
            usedTargets.add(target);
        }
        return mapped;
    }

    revisionesSourceItems(model, review = this.connectedReview) {
        if (!review?.consolidation.fromRevisionesExcel) return [];
        const ids = new Set(model.sourceIndexes.map(index => this.draft.rows[index]?.consolidatedItemId));
        const originals = review.consolidation.items.filter(item => ids.has(item.id));
        for (const index of model.sourceIndexes) {
            const row = this.draft.rows[index]?.sourceRow;
            if (!row?.sourceBlank) continue;
            const source = review.consolidation.roster?.find(item => item.saEmployeeId === row.sourceEmployeeId);
            if (source) originals.push(source);
        }
        return originals;
    }

    rememberRevisionesIdentity(model, employeeId, persist) {
        const review = this.connectedReview;
        const sources = this.revisionesSourceItems(model, review);
        const sourceIds = new Set(sources.map(item => item.saEmployeeId));
        if (!sourceIds.size || !this.revisionesTargetEligible(employeeId)) return;
        // Do not generalize a one-day duplicate decision to the entire period.
        const source = sources[0];
        const sameTarget = [...(review.consolidation.roster || []), ...review.consolidation.items].some(item => !sourceIds.has(item.saEmployeeId) &&
            (item.saEmployeeId === employeeId || review.identityOverrides.get(item.saEmployeeId) === employeeId));
        if (sourceIds.size !== 1 || sameTarget) {
            window.showNotification?.('Se guardó la selección del día, pero no se recordará para otros días: hay otra ficha del Excel con ese destino.', 'warning');
            return;
        }
        const previous = review.identityOverrides.get(source.saEmployeeId);
        if (!previous && source.saEmployeeId === employeeId) return;
        review.identityOverrides.set(source.saEmployeeId, employeeId);
        review.durableIdentityOverrides ??= new Set();
        if (previous !== employeeId) review.durableIdentityOverrides.delete(source.saEmployeeId);
        if (previous !== employeeId) window.showNotification?.('Asociación guardada para todos los días de este Excel.', 'success');
        const scope = this.revisionesAliasScope(review.consolidation, source.saEmployeeId);
        if (scope && this.aliasStore && (persist || previous) &&
            (!persist || !review.durableIdentityOverrides.has(source.saEmployeeId))) {
            // Queue immediately in the store, before any asynchronous guard. A new
            // modal can therefore await the same scope even if this one closes.
            const saving = this.recordRevisionesAlias(scope, source, employeeId, persist, review);
            this.revisionesAliasSave = Promise.all([this.revisionesAliasSave, saving]);
        }
    }

    async recordRevisionesAlias(scope, source, employeeId, persist, review = this.connectedReview) {
        try {
            const employee = this.employees.find(candidate => candidate.id === employeeId);
            const beforeWrite = async () => {
                this.assertCrossProjectRevisionesEnabled(review.consolidation);
                const current = await this.guardRevisionesExcel({ dates: [] });
                if (!current.employees.some(candidate => candidate.id === employeeId &&
                    isMiniAttendanceEmployeeEligible(candidate) && entityInScope(candidate, this.entityScope))) {
                    throw new Error('El empleado ya no está en la obra abierta.');
                }
            };
            const identity = { scope, rawNumber: source.displayNumber, rawName: source.displayName };
            if (persist) {
                await this.aliasStore.record({ ...identity, targetEmployeeId: employeeId,
                    targetNumberSnapshot: employee?.number ?? null, targetNameSnapshot: employee?.name ?? null },
                { allowReplace: true, actorUid: this.actorUid, beforeWrite });
                if (review.identityOverrides.get(source.saEmployeeId) === employeeId) {
                    review.durableIdentityOverrides.add(source.saEmployeeId);
                }
                window.showNotification?.('Asociación guardada en la memoria de Excel para futuras importaciones de estas obras.', 'success');
            } else {
                await this.aliasStore.forget(identity, { actorUid: this.actorUid, beforeWrite });
                review.durableIdentityOverrides.delete(source.saEmployeeId);
            }
        } catch (error) {
            window.showNotification?.('Se mantuvo el vínculo en este Excel, pero no se pudo recordar para futuras importaciones: ' +
                (error?.message || 'error desconocido'), 'error');
        }
    }

    loadConnectedReviewDay() {
        this.summaryEditingKey = null;
        const review = this.connectedReview;
        if (!review) return;
        // Loading older days can replace the attendance map while the modal is open.
        if (review.consolidation.fromRevisionesExcel && this.getRevisionesAttendance) {
            this.attendance = this.getRevisionesAttendance();
        }
        while (review.index < review.dates.length) {
            const date = review.dates[review.index];
            if (review.appliedDates.has(date)) { review.index++; continue; }
            if (review.consolidation.fromRevisionesExcel) {
                const prefix = '-' + date;
                review.forceApprovals = new Map();
                review.attendanceBefore = new Map(Object.entries(toRaw(this.attendance))
                    .filter(([id]) => id.endsWith(prefix)).map(([id, item]) => [id, JSON.stringify(item)]));
            }
            this.draft = createMiniAttendanceDraftFromConsolidatedDay({
                date,
                items: this.getRevisionesDayItems(review, date),
                employees: toRaw(this.employees),
                attendance: toRaw(this.attendance),
                regularLimit: this.regularLimit, preserveHourSplit: !!review.consolidation.fromRevisionesExcel,
                sumRevisionesOvertime: review.consolidation.sumRevisionesOvertime === true
            });
            // Un día sin nada que cambiar (solo «sin asistencia» sin registro en
            // SA) no requiere revisión.
            if (this.draft.rows.length > 0 || review.consolidation.fromRevisionesExcel) break;
            review.skippedDates.add(date);
            review.index++;
        }
        this.conflictPlan = null;
        this.duplicateHourChoices?.clear?.();
        this.resetApplyState();
        if (review.index >= review.dates.length) {
            review.index = Math.max(0, review.dates.length - 1);
            this.completeConnectedDayReview();
            return;
        }
        this.stage = 'setup';
        this.startReview();
    }

    /** Días que faltan y tienen algo que revisar (un día sin cambios se salta). */
    connectedReviewRemainingDates() {
        const review = this.connectedReview;
        if (!review) return [];
        const remaining = review.dates.slice(review.index + 1).filter(date => !review.appliedDates.has(date));
        // Excel dates are already derived from positive, validated report rows.
        if (review.consolidation.fromRevisionesExcel) return remaining;
        const employees = toRaw(this.employees);
        const attendance = toRaw(this.attendance);
        return remaining.filter(date =>
            createMiniAttendanceDraftFromConsolidatedDay({
                date, items: review.consolidation.items || [], employees, attendance, regularLimit: this.regularLimit, preserveHourSplit: !!review.consolidation.fromRevisionesExcel
            }).rows.length > 0
        );
    }

    async recordConnectedDayApplied(date) {
        const review = this.connectedReview;
        if (!review || !date) return;
        review.appliedDates.add(date);
        if (!review.consolidation.fromRevisionesExcel && this.consolidationStore && this.saProjectId && this.activeConsolidationId) {
            try {
                this.activeConsolidationRecord = await this.consolidationStore.updateStatus(
                    this.saProjectId, this.activeConsolidationId, 'comparing_sa',
                    { appliedDates: [...review.appliedDates] }
                );
                this.resumableConsolidation = this.activeConsolidationRecord;
            } catch (error) {
                console.warn('No se pudo guardar el avance de la importación:', error);
            }
        }
    }

    nextConnectedReviewDay() {
        if (!this.connectedReview) return;
        this.connectedReview.index++;
        this.loadConnectedReviewDay();
    }

    leaveConnectedReview() {
        if (this.connectedReview?.consolidation.fromRevisionesExcel) return this.closeRevisionesExcel();
        this.connectedReview = null;
        this.stage = 'paste';
        this.draft = null;
        this.conflictPlan = null;
        this.resetApplyState();
        this.openConnectedInbox();
    }

    async completeConnectedDayReview() {
        const review = this.connectedReview;
        if (review?.consolidation.fromRevisionesExcel) {
            const count = review.appliedDates.size;
            const omitted = [...(review.scopeOmissions?.values() || [])];
            const omittedLabels = omitted.slice(0, 5).map(row => `${row.label} (${displayDate(row.date)})`).join(', ');
            const omissionText = omitted.length
                ? ` Jornadas omitidas por obra: ${omitted.length}. ${omittedLabels}${omitted.length > 5 ? ' y más (ver consola)' : ''}. No se modificaron.`
                : '';
            if (omitted.length > 5) console.info('[Excel Revisiones] Jornadas omitidas por obra', omitted);
            const deferred = [...new Set([...(review.unselectedDates || []), ...(review.deferredDates || [])])].sort();
            const pendingRows = [...(review.deferredRows?.values() || [])];
            const ignoredRows = [...(review.ignoredRows?.values() || [])];
            if (pendingRows.length > 5 || ignoredRows.length > 5) console.info('[Excel Revisiones] Jornadas pendientes e ignoradas', { pendingRows, ignoredRows });
            const pendingText = deferred.length ? ' Días pendientes/no seleccionados: ' + deferred.map(displayDate).join(', ') + '.' : '';
            const rowText = pendingRows.length ? ' Jornadas dejadas pendientes: ' + pendingRows.length + ' (' + pendingRows.slice(0, 5).map(row => row.label + ' · ' + displayDate(row.date)).join(', ') + (pendingRows.length > 5 ? ' y más' : '') + '). Vuelve a importar el documento para revisarlas.' : '';
            const ignoredText = ignoredRows.length ? ' Jornadas ignoradas: ' + ignoredRows.length + ' (' + ignoredRows.slice(0, 5).map(row => row.label + ' · ' + displayDate(row.date)).join(', ') + (ignoredRows.length > 5 ? ' y más (ver consola)' : '') + ').' : '';
            const identicalText = review.identicalDates?.length ? ' Días iguales sin cambios: ' + review.identicalDates.length + '.' : '';
            this.closeRevisionesExcel((count ? `Importación de Revisiones completada. Días revisados en SA: ${count}.` : 'No se guardaron jornadas de este documento.') + identicalText + pendingText + rowText + ignoredText + omissionText +
                (review.forcedApplied?.size ? ` Jornadas reasignadas con nota: ${review.forcedApplied.size}.` : ''));
            return;
        }
        const drafts = this.savedDrafts.filter(draft => this.selectedDraftIds.has(draft.submissionId));
        const incorporatedAt = Date.now();
        const workDates = review ? [...review.dates] : [];
        try {
            await this.reviewStatusPromise;
            if (this.inboxStore) {
                await Promise.all(drafts.map(draft => this.inboxStore.updateStatus(
                    draft.saProjectId,
                    draft.submissionId,
                    'incorporated',
                    { metadata: { incorporatedAt, incorporatedWorkDates: workDates } }
                )));
            }
            if (this.consolidationStore && this.saProjectId && this.activeConsolidationId) {
                await this.consolidationStore.updateStatus(this.saProjectId, this.activeConsolidationId, 'incorporated', {
                    appliedDates: review ? [...review.appliedDates] : [],
                    incorporatedAt
                });
            }
            try { globalThis.refreshSaP2PHeaderIndicator?.(); } catch (_) {}
            const completedCount = drafts.length;
            this.selectedDraftIds.clear();
            this.consolidatedResult = null;
            this.consolidationProposal = null;
            this.activeConsolidationId = null;
            this.activeConsolidationRecord = null;
            this.connectedReview = null;
            this.draft = null;
            this.conflictPlan = null;
            this.resetApplyState();
            this.stage = 'paste';
            this.connectedView = 'inbox';
            this.completionStatusMessage = `Importación completada. ${completedCount} borrador${completedCount === 1 ? '' : 'es'} marcado${completedCount === 1 ? '' : 's'} como incorporado${completedCount === 1 ? '' : 's'}.`;
            if (this.inboxStore) {
                this.savedDrafts = await this.inboxStore.list(this.saProjectId ? { saProjectId: this.saProjectId } : null);
            }
            await this.loadResumableConsolidation();
            this.render();
            try {
                const completionEl = this.host?.querySelector('.mini-import-completion-message');
                signalP2PSuccess(P2P_SUCCESS_EVENTS.IMPORT_COMPLETED, {
                    message: this.completionStatusMessage,
                    title: 'Importación completada',
                    statusEl: completionEl || undefined,
                    pulseEl: completionEl || undefined
                });
            } catch (_) {}
        } catch (err) {
            console.error('Error completing connected import:', err);
            this.completionStatusMessage = 'No se pudo completar la importación. Los borradores no fueron marcados como incorporados.';
            this.render();
        }
    }

    async resumeConsolidation(record = this.resumableConsolidation) {
        if (!record) return;
        this.activeConsolidationId = record.consolidationId;
        this.activeConsolidationRecord = record;
        this.selectedDraftIds.clear();
        for (const ref of record.sourceRefs || []) {
            if (ref.submissionId) this.selectedDraftIds.add(ref.submissionId);
        }
        const miniStage = record.status === 'resolving' || record.schema === 'mini-attendance-consolidation-progress/v1';
        this.consolidatedResult = record;
        this.consolidationProposal = null;
        if (!miniStage) {
            // Consolidado ya creado: sigue en la vista elegida en Ajustes.
            if (this.connectedReviewMode === 'compare') {
                this.beginSaComparison(record);
                return;
            }
            this.beginConnectedDayReview(record, { appliedDates: record.appliedDates || [] });
            return;
        }
        this.multiDayResolver = createMultiDayAttendanceResolver({
            consolidation: record,
            employees: toRaw(this.employees),
            attendance: toRaw(this.attendance),
            positions: toRaw(this.positions),
            saProjectId: this.saProjectId,
            entityScope: this.entityScope ? toRaw(this.entityScope) : null,
            regularLimit: this.regularLimit,
            applyPlan: this.applyPlan,
            mergeOvertimeIntoNormal: this.mergeOvertimeIntoNormal,
            stage: 'mini',
            completedMiniDates: record.completedDays || []
        });
        const rememberedCount = await this.applyRememberedConnectedIdentities();
        if (rememberedCount > 0) await this.persistMiniProgress();
        if (await this.advanceSingleMiniIfReady()) return;
        const dates = this.multiDayResolver.workDates || [];
        const firstPending = dates.findIndex(date => this.multiDayResolver.getDayState(date)?.status !== 'mini_day_completed');
        this.consolidationDayIndex = firstPending >= 0 ? firstPending : Math.max(0, dates.length - 1);
        this.connectedView = 'consolidation';
        this.clearResolvedRowsExpansion();
        this.render();
    }

    async discardResumableConsolidation() {
        const record = this.resumableConsolidation;
        if (!record || !this.consolidationStore) return;
        await this.consolidationStore.discard(record.saProjectId, record.consolidationId, 'Descartado desde la bandeja');
        this.resumableConsolidation = null;
        await this.loadResumableConsolidation();
        this.render();
    }

    async discardActiveConsolidation() {
        if (this.consolidationStore && this.activeConsolidationId && this.saProjectId) {
            await this.consolidationStore.discard(this.saProjectId, this.activeConsolidationId, 'Descartado por el usuario para crear una nueva revisión');
        }
        this.activeConsolidationId = null;
        this.activeConsolidationRecord = null;
        this.resumableConsolidation = null;
        this.consolidatedResult = null;
        this.consolidationProposal = null;
        this.multiDayResolver = null;
        this.consolidationDayIndex = 0;
        this.selectedDraftIds.clear();
        this.connectedView = 'inbox';
        this.clearResolvedRowsExpansion();
        await this.loadResumableConsolidation();
        this.render();
    }

    openConnectedConsolidation() {
        if (!this.consolidatedResult) return;
        this.connectedView = 'consolidation';
        this.render();
    }

    setGroupingMode(mode) {
        this.groupingMode = mode;
        this.render();
    }

    setDraftSortMode(mode) {
        this.draftSortMode = mode === 'updatedAt' ? 'updatedAt' : 'workDate';
        this.render();
    }

    setDraftStatusFilter(filter) {
        const allowed = new Set(['all', 'new', 'not-incorporated', 'incorporated']);
        this.draftStatusFilter = allowed.has(filter) ? filter : 'all';
        this.render();
    }

    getVersionGroups() {
        const bySeries = new Map();
        for (const draft of this.savedDrafts) {
            const seriesKey = draft.versioning?.seriesKey || `legacy:${draft.submissionId}`;
            if (!bySeries.has(seriesKey)) bySeries.set(seriesKey, []);
            bySeries.get(seriesKey).push(draft);
        }
        return [...bySeries.entries()].map(([seriesKey, drafts]) => {
            const ordered = [...drafts].sort((a, b) => Number(a.receivedAt || 0) - Number(b.receivedAt || 0));
            const original = ordered.find(item => item.versioning?.role === 'original') || ordered[0];
            const current = ordered.find(item => item.versioning?.role === 'current') || ordered[ordered.length - 1];
            const selected = ordered.find(item => this.selectedDraftIds.has(item.submissionId)) || null;
            const diff = current?.versioning?.diffFromOriginal || original?.versioning?.diffFromOriginal || null;
            return { seriesKey, original, current, selected, diff, updateCount: Math.max(Number(original?.versioning?.updateCount || 0), Number(current?.versioning?.updateCount || 0)) };
        }).filter(group => {
            // A zero-only first report is not actionable, but a zero-hour Current
            // that is a real revision of prior attendance must stay visible.
            try {
                return draftIsActionableRevision(group?.current);
            } catch {
                return true;
            }
        });
    }

    getVisibleDateSections() {
        const visible = this.getVisibleVersionGroups();
        const byDate = new Map();
        for (const group of visible) {
            const workDate = group?.current?.workDate || group?.original?.workDate || 'sin-fecha';
            if (!byDate.has(workDate)) byDate.set(workDate, []);
            byDate.get(workDate).push(group);
        }
        const updatedTime = draft => Number(draft?.updatedAt || draft?.receivedAt || 0);
        for (const groups of byDate.values()) {
            groups.sort((a, b) => updatedTime(b.current) - updatedTime(a.current) || String(a.seriesKey).localeCompare(String(b.seriesKey)));
        }
        const sections = [...byDate.entries()].map(([workDate, groups]) => ({
            workDate,
            displayDate: displayDate(workDate) || workDate,
            groups
        }));
        if (this.draftSortMode === 'updatedAt') {
            const maxTime = section => Math.max(0, ...section.groups.map(group => updatedTime(group.current)));
            sections.sort((a, b) => maxTime(b) - maxTime(a) || String(b.workDate).localeCompare(String(a.workDate)));
        } else {
            sections.sort((a, b) => String(b.workDate).localeCompare(String(a.workDate)));
        }
        return sections;
    }

    getSelectableVisibleGroups() {
        return this.getVisibleVersionGroups().filter(group => !isIncorporatedDraft(group?.current));
    }

    isAllVisibleSelected() {
        const selectable = this.getSelectableVisibleGroups();
        if (!selectable.length) return false;
        return selectable.every(group => [group.original, group.current].some(item => item?.submissionId && this.selectedDraftIds.has(item.submissionId)));
    }

    toggleSelectAllVisible() {
        const selectable = this.getSelectableVisibleGroups();
        if (!selectable.length) return;
        if (this.isAllVisibleSelected()) {
            for (const group of selectable) {
                for (const draft of [group.original, group.current]) {
                    if (draft?.submissionId) this.selectedDraftIds.delete(draft.submissionId);
                }
            }
        } else {
            for (const group of selectable) {
                for (const draft of [group.original, group.current]) {
                    if (draft?.submissionId) this.selectedDraftIds.delete(draft.submissionId);
                }
                const choice = group.current || group.original;
                if (choice?.submissionId && !isIncorporatedDraft(choice)) this.selectedDraftIds.add(choice.submissionId);
            }
        }
        this.render();
    }

    getVisibleVersionGroups() {
        const groups = this.getVersionGroups().filter(group => {
            const draft = group.current;
            if (this.draftStatusFilter === 'new') return draft?.status === 'pending';
            if (this.draftStatusFilter === 'not-incorporated') return !isIncorporatedDraft(draft);
            if (this.draftStatusFilter === 'incorporated') return isIncorporatedDraft(draft);
            return true;
        });
        const updatedTime = draft => Number(draft?.updatedAt || draft?.receivedAt || 0);
        return groups.sort((a, b) => {
            if (this.draftSortMode === 'updatedAt') {
                return updatedTime(b.current) - updatedTime(a.current) || String(b.current?.workDate || '').localeCompare(String(a.current?.workDate || ''));
            }
            return String(b.current?.workDate || '').localeCompare(String(a.current?.workDate || '')) || updatedTime(b.current) - updatedTime(a.current);
        });
    }

    toggleVersionGroupSelection(group, checked) {
        for (const draft of [group.original, group.current]) {
            if (draft?.submissionId) this.selectedDraftIds.delete(draft.submissionId);
        }
        if (checked) {
            const choice = group.selected || group.current || group.original;
            if (choice?.submissionId && !isIncorporatedDraft(choice)) this.selectedDraftIds.add(choice.submissionId);
        }
        this.render();
    }

    selectVersionForGroup(group, draft) {
        const wasSelected = [group.original, group.current].some(item => item?.submissionId && this.selectedDraftIds.has(item.submissionId));
        for (const item of [group.original, group.current]) {
            if (item?.submissionId) this.selectedDraftIds.delete(item.submissionId);
        }
        if (wasSelected && draft?.submissionId && !isIncorporatedDraft(draft)) this.selectedDraftIds.add(draft.submissionId);
        this.render();
    }

    getVisibleDrafts() {
        const filtered = this.savedDrafts.filter(draft => {
            if (this.draftStatusFilter === 'new') return draft.status === 'pending';
            if (this.draftStatusFilter === 'not-incorporated') return !isIncorporatedDraft(draft);
            if (this.draftStatusFilter === 'incorporated') return isIncorporatedDraft(draft);
            return true;
        });
        const updatedTime = draft => Number(draft?.updatedAt || draft?.receivedAt || 0);
        return [...filtered].sort((a, b) => {
            if (this.draftSortMode === 'updatedAt') {
                return updatedTime(b) - updatedTime(a) || String(b.workDate || '').localeCompare(String(a.workDate || ''));
            }
            return String(b.workDate || '').localeCompare(String(a.workDate || '')) || updatedTime(b) - updatedTime(a);
        });
    }

    toggleDraftSelection(submissionId) {
        const draft = this.savedDrafts.find(item => item.submissionId === submissionId);
        if (isIncorporatedDraft(draft)) return;
        if (this.selectedDraftIds.has(submissionId)) {
            this.selectedDraftIds.delete(submissionId);
        } else {
            this.selectedDraftIds.add(submissionId);
        }
        this.render();
    }

    async markDraftsReviewed(drafts) {
        if (!this.inboxStore) return;
        const pending = drafts.filter(draft => draft.status === 'pending');
        if (!pending.length) return;
        const reviewedAt = Date.now();
        this.savedDrafts = this.savedDrafts.map(draft => pending.some(item => item.submissionId === draft.submissionId)
            ? { ...draft, status: 'reviewed', updatedAt: reviewedAt, metadata: { ...(draft.metadata || {}), reviewedAt } }
            : draft);
        try {
            const persisted = await Promise.all(pending.map(draft => this.inboxStore.updateStatus(
                draft.saProjectId,
                draft.submissionId,
                'reviewed',
                { metadata: { reviewedAt } }
            )));
            const byId = new Map(persisted.map(record => [record.submissionId, record]));
            this.savedDrafts = this.savedDrafts.map(draft => byId.get(draft.submissionId) || draft);
            try { globalThis.refreshSaP2PHeaderIndicator?.(); } catch (_) {}
        } catch (err) {
            console.warn('No se pudo marcar el borrador como revisado:', err);
        }
    }

    async completeConnectedImport() {
        if (this.textComparison) {
            if (this.applyStatus === 'success') this.close();
            return;
        }
        if (!this.multiDayResolver || !this.inboxStore || !this.selectedDraftIds.size) return;
        const summary = this.multiDayResolver.getMultiDaySummary();
        if (!summary.totalDays || summary.appliedDaysCount !== summary.totalDays) return;
        const drafts = this.savedDrafts.filter(draft => this.selectedDraftIds.has(draft.submissionId));
        if (!drafts.length) return;
        const incorporatedAt = Date.now();
        try {
            await this.reviewStatusPromise;
            await Promise.all(drafts.map(draft => this.inboxStore.updateStatus(
                draft.saProjectId,
                draft.submissionId,
                'incorporated',
                { metadata: { incorporatedAt, incorporatedWorkDates: [...summary.workDates] } }
            )));
            if (this.consolidationStore && this.saProjectId && this.activeConsolidationId) {
                try {
                    await this.consolidationStore.updateStatus(this.saProjectId, this.activeConsolidationId, 'incorporated', {
                        appliedDates: [...summary.workDates],
                        incorporatedAt
                    });
                } catch (error) {
                    console.warn('No se pudo cerrar el consolidado:', error);
                }
            }
            this.savedDrafts = await this.inboxStore.list(
                this.saProjectId ? { saProjectId: this.saProjectId } : null
            );
            try { globalThis.refreshSaP2PHeaderIndicator?.(); } catch (_) {}
            const completedCount = drafts.length;
            this.selectedDraftIds.clear();
            this.consolidatedResult = null;
            this.consolidationProposal = null;
            this.multiDayResolver = null;
            this.activeConsolidationId = null;
            this.activeConsolidationRecord = null;
            this.connectedView = 'inbox';
            this.completionStatusMessage = `Importación completada. ${completedCount} borrador${completedCount === 1 ? '' : 'es'} marcado${completedCount === 1 ? '' : 's'} como incorporado${completedCount === 1 ? '' : 's'}.`;
            await this.loadResumableConsolidation();
            this.render();
            try {
                const completionEl = this.host?.querySelector('.mini-import-completion-message');
                signalP2PSuccess(P2P_SUCCESS_EVENTS.IMPORT_COMPLETED, {
                    message: this.completionStatusMessage,
                    title: 'Importación completada',
                    statusEl: completionEl || undefined,
                    pulseEl: completionEl || undefined
                });
            } catch (_) {}
        } catch (err) {
            console.error('Error completing connected import:', err);
            this.completionStatusMessage = 'No se pudo completar la importación. Los borradores no fueron marcados como incorporados.';
            this.render();
        }
    }

    async consolidateSelectedDrafts() {
        const drafts = this.getSelectedSourceDrafts();
        if (!drafts.length) return;

        // Never feed AppState's recursive proxies into the reconciliation engine.
        // A previously stored/frozen attendance record can contain non-configurable
        // nested values (for example positionHours); recursively proxying those values
        // violates Proxy invariants.  toRaw() crosses this boundary with plain mutable
        // snapshots while the canonical writer remains the only path back to state.
        const employeesSnapshot = toRaw(this.employees);
        const attendanceSnapshot = toRaw(this.attendance);
        const positionsSnapshot = toRaw(this.positions);
        const entityScopeSnapshot = this.entityScope ? toRaw(this.entityScope) : null;

        this.consolidatedResult = consolidateAttendanceSubmissions(drafts, {
            expectedSaProjectId: this.saProjectId
        });
        this.consolidationProposal = null;
        this.activeConsolidationId = this._newConsolidationId();
        this.activeConsolidationRecord = null;
        this.multiDayResolver = createMultiDayAttendanceResolver({
            consolidation: this.consolidatedResult,
            employees: employeesSnapshot,
            attendance: attendanceSnapshot,
            positions: positionsSnapshot,
            saProjectId: this.saProjectId,
            entityScope: entityScopeSnapshot,
            regularLimit: this.regularLimit,
            applyPlan: this.applyPlan,
            stage: 'mini'
        });
        if (typeof this.aliasStore?.lookup === 'function') {
            await this.applyRememberedConnectedIdentities();
        }
        this.connectedView = 'consolidation';
        this.consolidationDayIndex = 0;
        this.clearResolvedRowsExpansion();
        this.reviewStatusPromise = this.markDraftsReviewed(drafts);
        await this.persistMiniProgress();
        if (await this.advanceSingleMiniIfReady()) return;
        this.render();
    }

    async handleFetchConnected({ targetMiniIds = null } = {}) {
        if (this.isFetchingConnected) return;

        if (typeof this.onRequestSubmissions !== 'function') {
            this.transportStatusMessage = 'Transporte P2P en preparación: callback seam disponible (onRequestSubmissions).';
            this.render();
            return;
        }

        const isRetry = Array.isArray(targetMiniIds) && targetMiniIds.length > 0;
        const previousFailedTargets = new Set(isRetry ? this.failedMiniTargets : []);
        if (!isRetry) this.failedMiniTargets = [];
        const requestedMiniId = isRetry ? '' : this.selectedMiniId;
        const activeTargets = isRetry
            ? this.linkedMinis.filter(m =>
                targetMiniIds.includes(m.id) ||
                targetMiniIds.includes(m.peerId) ||
                targetMiniIds.includes(m.deviceId)
            )
            : (requestedMiniId
                ? this.linkedMinis.filter(m => (m.id || m.deviceId || m.peerId) === requestedMiniId)
                : this.linkedMinis);

        this.isFetchingConnected = true;
        this.connectionState = 'connecting';
        this.activeAbortController = new AbortController();

        // Initialize or update progress state for active targets
        activeTargets.forEach(target => {
            const peerKey = target.peerId || target.id || target.deviceId;
            this.peerProgress.set(peerKey, {
                peerId: peerKey,
                peerName: target.name || target.displayName || 'Mini',
                alias: target.alias || null,
                lastSeenAt: target.lastSeenAt || null,
                state: 'connecting',
                message: `Conectando con ${target.name || 'Mini'}…`
            });
        });

        if (isRetry) {
            this.transportStatusMessage = `Reintentando transferencia de ${targetMiniIds.length} Mini(s)...`;
        } else if (requestedMiniId) {
            const targetName = activeTargets[0]?.name || 'Mini vinculado';
            this.transportStatusMessage = `Transfiriendo asistencia desde ${targetName}...`;
        } else {
            this.transportStatusMessage = this.linkedMinis.length > 1
                ? `Transfiriendo asistencia desde ${this.linkedMinis.length} Minis vinculados...`
                : 'Transfiriendo asistencia desde el Mini vinculado...';
        }

        // Render once at start to mount in-flight UI, cancel button, and initial progress state
        this.render();

        try {
            const result = await this.onRequestSubmissions({
                miniId: requestedMiniId,
                targetMiniIds: isRetry ? targetMiniIds : null,
                date: this.connectedDate,
                rangeStart: this.connectedRangeStart,
                rangeEnd: this.connectedRangeEnd,
                groupingMode: this.groupingMode,
                signal: this.activeAbortController.signal,
                onProgress: (progress) => this.handlePeerProgress(progress)
            });

            if (this.inboxStore) {
                try {
                    this.savedDrafts = await this.inboxStore.list(
                        this.saProjectId ? { saProjectId: this.saProjectId } : null
                    );
                } catch (_) {}
            }

            const failedThisAttempt = new Set(
                Array.isArray(result?.errors)
                    ? result.errors.map(e => e.peer?.peerId || e.peer?.id || e.peer?.deviceId).filter(Boolean)
                    : []
            );
            if (isRetry) {
                // Differential retry: only mutate the peers that were retried.
                for (const targetId of targetMiniIds) previousFailedTargets.delete(targetId);
                for (const targetId of failedThisAttempt) previousFailedTargets.add(targetId);
                this.failedMiniTargets = [...previousFailedTargets];
            } else {
                this.failedMiniTargets = [...failedThisAttempt];
            }

            const stillHasFailures = this.failedMiniTargets.length > 0;
            if (result?.hasPartialError || result?.status === 'partial_success' || stillHasFailures) {
                this.connectionState = 'partial_success';
                const baseMessage = result?.message || 'Asistencia transferida parcialmente desde algunos Minis.';
                this.transportStatusMessage = stillHasFailures && isRetry
                    ? `${baseMessage} · ${this.failedMiniTargets.length} Mini(s) aún pendientes de transferir.`
                    : baseMessage;
            } else {
                this.connectionState = 'success';
                const count = result?.importedCount ?? (Array.isArray(result?.submissions) ? result.submissions.length : (result?.totalSubmissions ?? ''));
                const countText = count !== '' ? ` (${count} importados)` : '';
                this.transportStatusMessage = result?.message || `Asistencia transferida y guardada en borrador${countText}.`;
            }
        } catch (error) {
            if (this.inboxStore) {
                try {
                    this.savedDrafts = await this.inboxStore.list(
                        this.saProjectId ? { saProjectId: this.saProjectId } : null
                    );
                } catch (_) {}
            }

            const isAbort = error?.name === 'AbortError' ||
                error?.message?.includes('cancelad') ||
                this.connectionState === 'cancelled';

            if (isAbort) {
                this.connectionState = 'cancelled';
                this.transportStatusMessage = 'Transferencia cancelada por el usuario.';
            } else {
                this.connectionState = 'error';
                this.transportStatusMessage = `Error: ${error.message || error}`;
            }

            const failedThisAttempt = new Set(
                Array.isArray(error?.errors) && error.errors.length > 0
                    ? error.errors.map(e => e.peer?.peerId || e.peer?.id || e.peer?.deviceId).filter(Boolean)
                    : activeTargets.map(t => t.peerId || t.id || t.deviceId).filter(Boolean)
            );
            if (isRetry) {
                if (!isAbort) {
                    for (const targetId of targetMiniIds) previousFailedTargets.delete(targetId);
                    for (const targetId of failedThisAttempt) previousFailedTargets.add(targetId);
                }
                this.failedMiniTargets = [...previousFailedTargets];
            } else {
                this.failedMiniTargets = [...failedThisAttempt];
            }
        } finally {
            this.isFetchingConnected = false;
            this.activeAbortController = null;
            // Render only while the modal/mounted host still exists.
            if (this.host) this.render();
            // Terminal success only: full success, never partial/error/cancelled
            // and never intermediate connecting/authenticating/requesting states.
            if (this.connectionState === 'success' && this.host) {
                try {
                    const statusEl = this.host.querySelector('[data-mini-transport-seam]');
                    signalP2PSuccess(P2P_SUCCESS_EVENTS.ATTENDANCE_TRANSFERRED, {
                        message: this.transportStatusMessage || 'Asistencia transferida correctamente',
                        title: 'Asistencia recibida',
                        statusEl: statusEl || undefined,
                        pulseEl: statusEl || undefined
                    });
                } catch (_) {}
            }
        }
    }

    handleCancelFetch() {
        if (this.activeAbortController) {
            this.activeAbortController.abort();
        }
    }

    handleRetryFailed() {
        if (this.failedMiniTargets.length > 0) {
            this.handleFetchConnected({ targetMiniIds: [...this.failedMiniTargets] });
        }
    }

    handlePeerProgress(progress) {
        if (!progress || !progress.peerId) return;
        const key = progress.peerId;
        const existing = this.peerProgress.get(key) || {};
        this.peerProgress.set(key, {
            ...existing,
            ...progress
        });
        this.updatePeerProgressDOM(progress);
    }

    /**
     * Targeted DOM patch for peer progress updates.
     * Avoids calling full this.render() on every progress tick to eliminate
     * UI flicker, element churn, loss of focus, and scroll position resets.
     * Full render is only performed once at start and once at conclusion.
     */
    updatePeerProgressDOM(progress) {
        if (!this.host) return;

        const peerId = progress.peerId;
        let statusBadge = this.host.querySelector(`[data-mini-peer-status="${peerId}"]`);
        if (!statusBadge) {
            const matched = this.linkedMinis.find(m => m.peerId === peerId || m.id === peerId || m.deviceId === peerId);
            if (matched) {
                const altKey = matched.id || matched.peerId || matched.deviceId;
                statusBadge = this.host.querySelector(`[data-mini-peer-status="${altKey}"]`);
            }
        }

        if (statusBadge) {
            statusBadge.textContent = this.getStateLabel(progress.state);
            statusBadge.dataset.miniPeerState = progress.state;
            statusBadge.className = `mini-import-peer-progress-status ${this.getStateClass(progress.state)}`.trim();
        }

        const noticeEl = this.host.querySelector('[data-mini-transport-seam]');
        if (noticeEl && progress.message) {
            noticeEl.textContent = progress.message;
            noticeEl.className = `mini-import-transport-notice is-${progress.state}`;
        }
    }

    getStateLabel(state) {
        switch (state) {
            case 'connecting': return 'Conectando…';
            case 'authenticating': return 'Autenticando…';
            case 'requesting': return 'Transfiriendo…';
            case 'receiving': return 'Recibiendo…';
            case 'success': return 'Completado';
            case 'timeout': return 'Tiempo agotado';
            case 'error': return 'Error';
            case 'cancelled': return 'Cancelado';
            case 'pending':
            default:
                return 'En espera';
        }
    }

    getStateClass(state) {
        switch (state) {
            case 'connecting':
            case 'authenticating':
            case 'requesting':
            case 'receiving':
                return 'is-active';
            case 'success':
                return 'is-success';
            case 'timeout':
                return 'is-timeout';
            case 'error':
                return 'is-error';
            case 'cancelled':
                return 'is-cancelled';
            default:
                return '';
        }
    }

    renderModeTabs() {
        const tabs = element('div', null, {
            className: 'mini-import-mode-tabs', dataset: { miniModeTabs: '' },
            role: 'group', 'aria-label': 'Origen de la asistencia'
        });
        for (const [mode, label] of [['paste', 'Texto'], ['document', 'Documento'], ['connected', 'Conectados']]) {
            const button = actionButton(label, `switch-mode-${mode}`, this.excelLoading);
            button.classList.add('mini-import-mode-btn');
            button.classList.toggle('is-active', this.importMode === mode);
            button.setAttribute('aria-pressed', String(this.importMode === mode));
            button.dataset.miniMode = mode;
            button.addEventListener('click', async () => {
                await this.setImportMode(mode);
                if (this.importMode === mode) this.host?.querySelector(`[data-mini-mode="${mode}"]`)?.focus();
            });
            tabs.append(button);
        }
        return tabs;
    }

    renderPaste() {
        const section = element('div', null, { className: 'mini-import-paste' });
        section.append(renderTopbar(1, 4, 'Importar asistencia desde Mini', 'Paso 1 · Pegado', 'PEGADO', () => this.close()));
        const content = element('div', null, { className: 'mini-import-content-gutter' });
        content.append(this.renderModeTabs());
        const id = `mini-attendance-source-${this.controlId}`;
        const label = element('label', 'Pega el reporte de Mini enviado por WhatsApp', { htmlFor: id });
        const textarea = element('textarea', null, {
            id,
            rows: 8,
            placeholder: 'Pega aquí el reporte copiado desde WhatsApp o la app Mini...',
            value: this.source,
            dataset: { miniSource: '' }
        });
        const analyze = actionButton('Analizar reporte', 'analyze', !this.source.trim());
        analyze.classList.add('mini-import-action-primary');
        const paste = actionButton('Pegar texto', 'paste-clipboard');
        const clear = actionButton('Borrar todo', 'clear-text', !this.source);
        const feedback = element('p', '', { className: 'mini-import-help mini-import-input-feedback', role: 'status' });
        for (const button of [paste, clear]) button.classList.add('mini-import-action-secondary');
        const sync = () => {
            this.source = textarea.value;
            analyze.disabled = !this.source.trim();
            clear.disabled = !this.source;
            feedback.textContent = '';
        };
        textarea.addEventListener('input', sync);
        paste.addEventListener('click', async () => {
            const before = textarea.value;
            paste.disabled = true;
            try {
                const text = await navigator.clipboard.readText();
                if (!textarea.isConnected || textarea.value !== before) return;
                if (!text.trim()) {
                    feedback.textContent = 'El portapapeles no contiene texto.';
                    textarea.focus();
                    return;
                }
                textarea.value = text;
                sync();
                feedback.textContent = 'Texto pegado.';
                textarea.focus();
            } catch {
                feedback.textContent = 'El navegador no permitió leer el portapapeles. Pega en el cuadro con Ctrl+V, ⌘+V o con el menú del dispositivo.';
                textarea.focus();
            } finally {
                paste.disabled = false;
            }
        });
        clear.addEventListener('click', () => {
            textarea.value = '';
            sync();
            feedback.textContent = 'Texto borrado.';
            textarea.focus();
        });
        analyze.addEventListener('click', async () => {
            if (this.textAliasSave) await this.textAliasSave;
            if (this.host && this.stage === 'paste' && this.importMode === 'paste') this.analyze();
        });
        const toolbar = element('div', null, { className: 'mini-import-text-tools' });
        toolbar.append(paste, clear);
        const footer = element('div', null, { className: 'mini-import-footer mini-import-footer-end' });
        footer.append(analyze);
        content.append(label, toolbar, textarea, feedback, footer);
        section.append(content);
        return section;
    }

    renderDocument() {
        const section = element('div', null, { className: 'mini-import-document' });
        section.append(renderTopbar(1, 4, 'Importar asistencia desde Mini', 'Paso 1 · Documento', 'EXCEL', () => this.close()));
        const content = element('div', null, { className: 'mini-import-content-gutter' });
        content.append(this.renderModeTabs());
        const canImport = Boolean(this.guardRevisionesExcel && this.saProjectId);
        const available = canImport && !this.excelLoading;
        const drop = element('div', null, { className: 'mini-import-excel-drop' });
        const title = element('strong', 'Excel de Revisiones');
        const description = element('p', canImport ? 'Arrastra y suelta el Excel aquí o búscalo en tus documentos.' : 'Abre una obra en SA para importar su Excel.', {
            id: `mini-excel-description-${this.controlId}`
        });
        const file = element('input', null, { type: 'file', accept: '.xlsx', hidden: true, disabled: !available });
        file.addEventListener('change', () => void this.openRevisionesExcel(file.files?.[0]));
        const choose = actionButton('Buscar archivo', 'choose-excel', !available);
        choose.classList.add('mini-import-action-primary');
        choose.setAttribute('aria-describedby', description.id);
        choose.addEventListener('click', () => file.click());
        let dragDepth = 0;
        drop.addEventListener('dragenter', event => {
            event.preventDefault();
            if (available) {
                dragDepth++;
                drop.classList.add('is-dragging');
            }
        });
        drop.addEventListener('dragover', event => {
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = available ? 'copy' : 'none';
        });
        drop.addEventListener('dragleave', () => {
            if (dragDepth > 0) dragDepth--;
            if (!dragDepth) drop.classList.remove('is-dragging');
        });
        drop.addEventListener('drop', event => {
            event.preventDefault();
            dragDepth = 0;
            drop.classList.remove('is-dragging');
            if (!available) return;
            const files = event.dataTransfer?.files;
            if (files?.length === 1) void this.openRevisionesExcel(files[0]);
            else if (files?.length > 1) {
                this.excelStatus = 'Suelta un solo Excel de Revisiones a la vez.';
                this.render();
            }
        });
        drop.append(title, description, choose, element('small', '.xlsx · Hasta 5 MB'), file);
        if (canImport) content.append(this.renderOvertimeMergeOption({ excel: true, disabled: !available }));
        content.append(drop);
        if (this.excelStatus) content.append(element('p', this.excelStatus, {
            className: 'mini-import-help mini-import-input-feedback', role: 'status'
        }));
        section.addEventListener('dragover', event => event.preventDefault());
        section.addEventListener('drop', event => event.preventDefault());
        section.append(content);
        return section;
    }

    getConnectedSourceKey(source) {
        if (!source) return '';
        const peerId = String(source.sourcePeerId || '').trim();
        if (peerId) return `peer:${peerId}`;
        const sourceId = String(source.sourceId || '').trim();
        const deviceId = String(source.deviceId || source.rawDeviceId || '').trim();
        if (sourceId && deviceId) return `source:${sourceId}|device:${deviceId}`;
        if (sourceId) return `source:${sourceId}`;
        if (deviceId) return `device:${deviceId}`;
        return '';
    }

    getConnectedMiniSourceCount() {
        const contributions = this.multiDayResolver?.contributingSubmissions ||
            this.consolidatedResult?.contributingSubmissions || [];
        const contributionIds = contributions
            .map(source => this.getConnectedSourceKey(source))
            .filter(Boolean);
        if (contributionIds.length > 0) return new Set(contributionIds).size;
        const devices = this.multiDayResolver?.devices || this.consolidatedResult?.devices || [];
        return new Set((devices || []).map(value => String(value || '').trim()).filter(Boolean)).size;
    }

    getConnectedIdentitySource(item) {
        if (!Array.isArray(item?.sources)) return null;
        return item.sources.find(source => source && source.missingRoster !== true) ||
            item.sources.find(Boolean) || null;
    }

    getConnectedIdentityDescriptor(item) {
        const source = this.getConnectedIdentitySource(item);
        const sourceId = this.getConnectedSourceKey(source);
        if (!this.saProjectId || !sourceId) return null;
        const rawNumber = source?.number ?? item?.displayNumber ?? '';
        const rawName = source?.name ?? item?.displayName ?? '';
        const number = normalizeMiniAttendanceNumber(rawNumber);
        const name = normalizeMiniAttendanceName(rawName);
        if (!number || !name) return null;
        const scope = {
            ownerUid: String(this.actorUid || 'local-device'),
            siteId: String(this.saProjectId),
            sourceId
        };
        return {
            scope,
            rawNumber,
            rawName,
            key: JSON.stringify([scope.ownerUid, scope.siteId, scope.sourceId, number, name])
        };
    }

    getConnectedIdentitySuggestions(item, limit = 3) {
        const source = this.getConnectedIdentitySource(item);
        if (!source || !this.multiDayResolver) return [];
        return rankMiniAttendanceEmployeeSuggestions({
            rawNumber: source.number ?? item?.displayNumber ?? '',
            rawName: source.name ?? item?.displayName ?? '',
            employees: this.multiDayResolver.getIdentityCandidates(),
            limit
        });
    }

    // Unlinked employees of the same Mini that SA can propose together, when this row
    // carries the salary or position Mini reported with the attendance.
    getAttendanceProfileGroup(item) {
        const source = this.getConnectedIdentitySource(item);
        if (!hasEmployeeProfile(source)) return null;
        if (!this.saProjectId) return null;
        const known = Array.isArray(this.multiDayResolver?.items) ? this.multiDayResolver.items : [];
        const items = known.includes(item) ? known : [...known, item];
        const peerId = attendanceProposalPeerId(source);
        try {
            const { groups } = buildAttendanceEmployeeProposals(items, { saProjectId: this.saProjectId });
            const group = groups.find(candidate => candidate.peerId === peerId);
            return group && group.itemIds.includes(item.id) ? group : null;
        } catch (error) {
            // Runs while rendering: an optional shortcut must never break the screen.
            console.warn('No se pudo preparar la propuesta de personal:', error);
            return null;
        }
    }

    async stageAndReviewEmployeeProposal(group) {
        ensureCss('projects-p2p');
        const deps = this.employeeIntakeDeps || await loadEmployeeIntakeDependencies();
        const scope = await deps.resolveScope();
        const entry = await deps.store.stage(group.proposal, { peerId: group.peerId, peerName: group.peerName, scope, local: true });
        await deps.openReview(entry, { saProjectId: this.saProjectId });
    }

    async openEmployeeIntakeFromAttendance(item) {
        try {
            const group = this.getAttendanceProfileGroup(item);
            if (!group) throw new Error('Esta asistencia no trae ficha numérica y nombre para proponer el empleado.');
            await this.stageAndReviewEmployeeProposal(group);
        } catch (error) {
            console.warn('No se pudo preparar el personal desde la asistencia:', error);
            window.showNotification?.(error?.message || 'No se pudo preparar el personal desde la asistencia.', 'error');
        }
    }

    // Pasted WhatsApp text: every row still without a match, proposed together. The
    // text has no salary (and no position for single-position employees), so the
    // review asks for them before creating anything.
    getTextProfileGroup(model) {
        if (!this.draft || !this.saProjectId || !model?.canIgnore || model.isInactive) return null;
        const rows = this.draft.rows
            .map((row, sourceIndex) => ({ row, sourceIndex }))
            .filter(({ row }) => row.match?.status === 'unmatched' && !row.excluded && !row.inactiveIdentity)
            .map(({ row, sourceIndex }) => ({ sourceIndex, ...row.sourceRow }));
        try {
            const items = attendanceItemsFromDraftRows(rows, { workDate: this.draft.confirmedDate || '' });
            const { groups } = buildAttendanceEmployeeProposals(items, { saProjectId: this.saProjectId });
            const group = groups.find(candidate => candidate.peerId === TEXT_ATTENDANCE_PEER_ID);
            const own = new Set((model.sourceIndexes || []).map(index => `draft-${index}`));
            return group && group.itemIds.some(id => own.has(id)) ? group : null;
        } catch (error) {
            // Runs while rendering: an optional shortcut must never break the screen.
            console.warn('No se pudo preparar la propuesta de personal:', error);
            return null;
        }
    }

    async openEmployeeIntakeFromText(model) {
        try {
            const group = this.getTextProfileGroup(model);
            if (!group) throw new Error('Esta fila no trae una ficha numérica y un nombre para proponer el empleado.');
            await this.stageAndReviewEmployeeProposal(this.connectedReview?.consolidation.fromRevisionesExcel
                ? { ...group, peerName: 'Excel de Revisiones' } : group);
        } catch (error) {
            console.warn('No se pudo preparar el personal desde el texto:', error);
            window.showNotification?.(error?.message || 'No se pudo preparar el personal desde el texto.', 'error');
        }
    }

    // After the intake is accepted: put the employees in the draft roster and confirm the
    // match of their rows. Hours stay unapproved so the user still reviews them.
    linkDraftRowsToAcceptedEmployees(mappings) {
        const review = this.connectedReview;
        const excel = review?.consolidation.fromRevisionesExcel;
        if (excel && (!this.entityScope?.enabled || this.entityScope.projectId !== this.saProjectId)) return;
        this.employees = excel ? state.employees.filter(employee => !employee.deletedAt &&
            entityInScope(employee, this.entityScope)) : state.employees;
        this.positions = excel ? state.positions.filter(position => !position.deletedAt &&
            entityInScope(position, this.entityScope)) : state.positions;
        if (excel && this.excelOriginalRoster) {
            this.excelOriginalRoster = { employees: state.employees, positions: state.positions };
        }
        const byLocalId = new Map((mappings || []).map(mapping => [mapping.miniLocalId, mapping.saEmployeeId]));
        let linked = 0;
        this.draft.rows.forEach((row, sourceIndex) => {
            if (row.excluded || row.match?.status !== 'unmatched') return;
            const employeeId = byLocalId.get(textRowLocalId(row.sourceRow.rawNumber, row.sourceRow.rawName));
            const employee = employeeId && this.employees.find(candidate => candidate.id === employeeId);
            if (!employee) return;
            try {
                this.draft = reactivateMiniAttendanceDraftEmployee(this.draft, employee);
                this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, { employeeId, approved: false });
                if (excel) {
                    const sourceItem = review.consolidation.items.find(item => item.id === row.consolidatedItemId);
                    if (sourceItem) {
                        review.identityOverrides ??= new Map();
                        review.identityOverrides.set(sourceItem.saEmployeeId, employeeId);
                    }
                }
                linked += 1;
            } catch (error) {
                console.warn('No se pudo vincular una fila del texto con el empleado aceptado:', error);
            }
        });
        if (!linked) return;
        this.resetApplyState();
        this.rebuildConflictPlan();
        if (this.host?.isConnected) this.render();
    }

    // Shared picker: connected Mini, pasted WhatsApp and Revisiones use the same
    // ranked suggestions, search and explicit selection. The select is kept as
    // the internal state consumed by the existing reconciliation controls.
    buildEmployeePicker({ empSelect, candidates, suggestions, key,
        placeholder = '-- Seleccionar empleado --', guided = true, onSelection = () => {} }) {
        const suggestionIds = new Set(suggestions.map(candidate => candidate.employee.id));
        const listId = `mini-picker-list-${nextEmployeePickerId++}`;
        const picker = element('div', null, {
            className: 'mini-employee-combobox',
            dataset: { miniEmployeeCombobox: key }
        });
        const trigger = element('button', placeholder, {
            type: 'button',
            className: 'mini-employee-combobox-trigger is-guided',
            dataset: { miniEmployeeTrigger: key },
            'aria-haspopup': 'listbox',
            'aria-expanded': 'false',
            'aria-label': 'Empleado SA',
            'aria-controls': listId
        });
        const panel = element('div', null, {
            className: 'mini-employee-combobox-panel',
            dataset: { miniEmployeePanel: key },
            hidden: true
        });
        const search = element('input', null, {
            type: 'search',
            className: 'mini-employee-search',
            placeholder: 'Buscar por número o nombre…',
            autocomplete: 'off',
            'aria-label': 'Buscar empleado'
        });
        panel.append(search);
        const list = element('div', null, { role: 'listbox',
            id: listId, 'aria-label': 'Empleados disponibles' });
        const empty = element('p', 'No hay empleados que coincidan.', {
            className: 'mini-import-help', role: 'status', hidden: true
        });

        const optionNodes = [];
        const appendEmployeeOption = (container, employee, {
            recommended = false,
            reasons = [],
            confidence = null
        } = {}) => {
            const label = `${employee.number ? '#' + employee.number + ' · ' : ''}${employee.name}`;
            const option = element('button', null, {
                type: 'button',
                className: `mini-employee-option${recommended ? ' is-recommended' : ''}`,
                dataset: {
                    miniEmployeeOption: employee.id,
                    miniRecommended: recommended ? 'true' : 'false',
                    miniConfidence: confidence || '',
                    searchText: normalizeMiniAttendanceName(`${employee.number || ''} ${normalizeMiniAttendanceNumber(employee.number) || ''} ${employee.name || ''}`)
                },
                role: 'option',
                'aria-selected': 'false'
            });
            const copy = element('span', null, { className: 'mini-employee-option-copy' });
            copy.append(element('strong', label));
            if (recommended && reasons.length > 0) {
                copy.append(element('small', reasons.join(' · ')));
            }
            option.append(copy);
            option.addEventListener('click', () => {
                empSelect.value = employee.id;
                closePanel();
                empSelect.dispatchEvent(new Event('change', { bubbles: true }));
                if (trigger.isConnected) trigger.focus({ preventScroll: true });
            });
            container.append(option);
            optionNodes.push(option);
        };

        if (suggestions.length > 0) {
            const recommendedSection = element('div', null, {
                className: 'mini-employee-option-section is-recommended',
                dataset: { miniRecommendedSection: '' }, role: 'group', 'aria-label': 'Recomendados'
            });
            recommendedSection.append(element('span', 'Recomendados', {
                className: 'mini-employee-option-heading', 'aria-hidden': 'true'
            }));
            suggestions.forEach(candidate => {
                appendEmployeeOption(recommendedSection, candidate.employee, {
                    recommended: true,
                    reasons: candidate.reasons, confidence: candidate.confidence
                });
            });
            list.append(recommendedSection);
        }

        const allSection = element('div', null, {
            className: 'mini-employee-option-section',
            dataset: { miniAllEmployeesSection: '' }, role: 'group', 'aria-label': 'Todos los empleados'
        });
        allSection.append(element('span', 'Todos los empleados', {
            className: 'mini-employee-option-heading', 'aria-hidden': 'true'
        }));
        candidates
            .filter(employee => !suggestionIds.has(employee.id))
            .forEach(employee => appendEmployeeOption(allSection, employee));
        list.append(allSection);
        panel.append(list, empty);

        const updateSelection = () => {
            const employee = candidates.find(candidate => candidate.id === empSelect.value) || null;
            trigger.textContent = employee
                ? `${employee.number ? '#' + employee.number + ' · ' : ''}${employee.name}`
                : placeholder;
            trigger.classList.toggle('is-guided', !employee && guided);
            trigger.setAttribute('aria-label', `Empleado SA: ${trigger.textContent}`);
            optionNodes.forEach(option => {
                option.setAttribute('aria-selected',
                    option.dataset.miniEmployeeOption === empSelect.value ? 'true' : 'false');
            });
            onSelection(employee);
        };
        const filterOptions = () => {
            const query = normalizeMiniAttendanceNumber(search.value) || normalizeMiniAttendanceName(search.value);
            optionNodes.forEach(option => {
                option.hidden = Boolean(query) && !option.dataset.searchText.includes(query);
            });
            for (const section of list.children) {
                section.hidden = ![...section.querySelectorAll('[data-mini-employee-option]')].some(option => !option.hidden);
            }
            empty.hidden = optionNodes.some(option => !option.hidden);
            list.hidden = !empty.hidden;
        };
        const closePanel = () => {
            panel.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
        };
        const openPanel = () => {
            panel.hidden = false;
            trigger.setAttribute('aria-expanded', 'true');
            search.value = '';
            filterOptions();
            panel.scrollTop = 0;
            search.focus({ preventScroll: true });
        };
        empSelect.addEventListener('change', updateSelection);
        trigger.addEventListener('click', () => panel.hidden ? openPanel() : closePanel());
        search.addEventListener('input', filterOptions);
        picker.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !panel.hidden) {
                event.preventDefault();
                event.stopPropagation();
                closePanel();
                trigger.focus({ preventScroll: true });
            } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                if (panel.hidden) { event.preventDefault(); openPanel(); return; }
                const visible = optionNodes.filter(option => !option.hidden);
                if (!visible.length) return;
                event.preventDefault();
                const index = visible.indexOf(document.activeElement);
                const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : visible.length - 1)
                    : Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
                visible[next].focus();
            }
        });
        picker.addEventListener('focusout', () => {
            window.setTimeout(() => {
                if (!picker.contains(document.activeElement)) closePanel();
            }, 0);
        });
        picker.append(trigger, panel, empSelect);
        updateSelection();
        return picker;
    }

    buildConnectedIdentityControls(item) {
        const resolveIdentityEl = element('div', null, {
            className: 'mini-identity-resolve-row',
            dataset: { miniUnresolvedIdentity: item.id }
        });
        resolveIdentityEl.append(element('span', 'Vincular a empleado SA:', {
            className: 'mini-control-label'
        }));

        const candidates = this.multiDayResolver.getIdentityCandidates();
        const suggestions = this.getConnectedIdentitySuggestions(item);
        const empSelect = element('select', null, {
            className: 'mini-employee-select-state',
            dataset: { miniSelectEmployee: item.id },
            hidden: true,
            'aria-hidden': 'true',
            tabIndex: -1
        });
        empSelect.append(element('option', '-- Seleccionar empleado --', {
            value: '', selected: true
        }));
        candidates.forEach(emp => {
            empSelect.append(element('option',
                `${emp.number ? '#' + emp.number + ' ' : ''}${emp.name}`,
                { value: emp.id }
            ));
        });

        const linkBtn = actionButton('Vincular', 'resolve-identity', true);
        linkBtn.dataset.miniItemId = item.id;
        linkBtn.classList.add('mini-link-identity-action');
        const picker = this.buildEmployeePicker({
            empSelect, candidates, suggestions, key: item.id,
            onSelection: employee => {
                linkBtn.disabled = !employee;
                linkBtn.classList.toggle('is-guided-action', Boolean(employee));
            }
        });
        linkBtn.addEventListener('click', async () => {
            if (!empSelect.value) return;
            await this.resolveConnectedIdentity(item, empSelect.value);
        });

        const ignoreBtn = actionButton('Ignorar', 'ignore-consolidated-attendance');
        ignoreBtn.classList.add('mini-import-action-secondary', 'mini-identity-ignore-action');
        ignoreBtn.dataset.miniItemId = item.id;
        ignoreBtn.setAttribute('aria-label', 'Ignorar esta asistencia');
        ignoreBtn.addEventListener('click', () => this.requestIgnoreConsolidatedItem(item));

        resolveIdentityEl.append(ignoreBtn, picker, linkBtn);
        const intakeActions = element('div', null, { className: 'mini-identity-intake-actions' });
        const profileGroup = this.getAttendanceProfileGroup(item);
        if (profileGroup) {
            const count = profileGroup.proposal.employees.length;
            const createBtn = actionButton(
                count > 1 ? `Crear o vincular con los datos de Mini (${count} empleados)` : 'Crear o vincular con los datos de Mini',
                'create-from-attendance'
            );
            createBtn.classList.add('mini-import-action-secondary');
            createBtn.addEventListener('click', () => this.openEmployeeIntakeFromAttendance(item));
            intakeActions.append(createBtn);
        }
        const registerBtn=actionButton('Registrar empleado desde Mini','register-mini-employee');
        registerBtn.classList.add('mini-import-action-secondary');
        registerBtn.addEventListener('click',async()=>{
            try{await window.openP2PRosterTransfer?.();window.showNotification?.('Solicita el personal del Mini, revisa su ficha y acepta. Esta asistencia se mantiene pendiente de aprobación.','info');}catch(error){window.showNotification?.(error.message||'No se pudo abrir la recepción de personal.','error');}
        });
        intakeActions.append(registerBtn);
        resolveIdentityEl.append(intakeActions);
        return resolveIdentityEl;
    }

    async applyRememberedConnectedIdentities() {
        if (!this.multiDayResolver || typeof this.aliasStore?.lookup !== 'function') return 0;
        const pendingIds = this.multiDayResolver.items
            .filter(item => !item.excluded && (!item.saEmployeeId || item.status === 'identity_conflict'))
            .map(item => item.id);
        const handledKeys = new Set();
        let resolvedCount = 0;
        for (const itemId of pendingIds) {
            const item = this.multiDayResolver.items.find(candidate => candidate.id === itemId);
            if (!item || item.excluded || item.saEmployeeId) continue;
            const descriptor = this.getConnectedIdentityDescriptor(item);
            if (!descriptor || handledKeys.has(descriptor.key)) continue;
            handledKeys.add(descriptor.key);
            try {
                const remembered = await this.aliasStore.lookup({
                    scope: descriptor.scope,
                    rawNumber: descriptor.rawNumber,
                    rawName: descriptor.rawName,
                    employees: this.multiDayResolver.getIdentityCandidates()
                });
                const targetEmployeeId = remembered?.status === 'remembered'
                    ? remembered.employee?.id
                    : null;
                if (!targetEmployeeId) continue;
                const matchingIds = this.multiDayResolver.items
                    .filter(candidate => {
                        if (candidate.excluded || candidate.saEmployeeId) return false;
                        return this.getConnectedIdentityDescriptor(candidate)?.key === descriptor.key;
                    })
                    .map(candidate => candidate.id);
                for (const matchingId of matchingIds) {
                    const current = this.multiDayResolver.items.find(candidate => candidate.id === matchingId);
                    if (!current || current.excluded || current.saEmployeeId) continue;
                    this.multiDayResolver.resolveItemIdentity(matchingId, targetEmployeeId);
                    resolvedCount += 1;
                }
            } catch (error) {
                console.warn('No se pudo reutilizar una vinculación Mini→SA recordada:', error);
            }
        }
        return resolvedCount;
    }

    async rememberConnectedIdentity(item, employeeId) {
        if (typeof this.aliasStore?.record !== 'function') return false;
        const descriptor = this.getConnectedIdentityDescriptor(item);
        const employee = this.employees.find(candidate => candidate.id === employeeId);
        if (!descriptor || !isMiniAttendanceEmployeeEligible(employee)) return false;
        try {
            await this.aliasStore.record({
                scope: descriptor.scope,
                rawNumber: descriptor.rawNumber,
                rawName: descriptor.rawName,
                targetEmployeeId: employeeId,
                targetNumberSnapshot: employee.number ?? null,
                targetNameSnapshot: employee.name ?? null
            }, { allowReplace: true, actorUid: this.actorUid });
            return true;
        } catch (error) {
            console.warn('La identidad se vinculó, pero no se pudo recordar para futuras importaciones:', error);
            window.showNotification?.(
                'La vinculación se aplicó a esta revisión, pero no se pudo guardar para próximas importaciones.',
                'warning'
            );
            return false;
        }
    }

    async advanceSingleMiniIfReady() {
        if (!this.multiDayResolver || this.multiDayResolver.stage !== 'mini') return false;
        if (this.getConnectedMiniSourceCount() !== 1) return false;
        const dates = this.multiDayResolver.workDates || [];
        if (!dates.length) return false;
        const canAdvance = dates.every(date => {
            const status = this.multiDayResolver.getDayState(date)?.status;
            return status === 'mini_day_ready' || status === 'mini_day_completed';
        });
        if (!canAdvance) return false;
        for (const date of dates) {
            if (this.multiDayResolver.getDayState(date)?.status === 'mini_day_ready') {
                this.multiDayResolver.completeMiniDay(date);
            }
        }
        await this.persistMiniProgress();
        await this.createMiniConsolidatedDraft();
        return true;
    }

    async resolveConnectedIdentity(item, employeeId) {
        if (!this.multiDayResolver || !item?.id || !employeeId) return;
        const descriptor = this.getConnectedIdentityDescriptor(item);
        const matchingIds = descriptor
            ? this.multiDayResolver.items
                .filter(candidate => {
                    if (candidate.excluded || candidate.saEmployeeId) return false;
                    return this.getConnectedIdentityDescriptor(candidate)?.key === descriptor.key;
                })
                .map(candidate => candidate.id)
            : [item.id];
        for (const itemId of matchingIds) {
            const current = this.multiDayResolver.items.find(candidate => candidate.id === itemId);
            if (!current || current.excluded || current.saEmployeeId) continue;
            this.multiDayResolver.resolveItemIdentity(itemId, employeeId);
        }
        await this.rememberConnectedIdentity(item, employeeId);
        if (this.multiDayResolver.stage === 'mini') {
            await this.persistMiniProgress();
            if (await this.advanceSingleMiniIfReady()) return;
        }
        this.render();
    }

    renderConnected() {
        const section = element('div', null, {
            className: `mini-import-paste mini-import-connected mini-import-connected-view-${this.connectedView}`,
            dataset: { miniConnectedView: this.connectedView }
        });
        const connectedStep = this.connectedView === 'inbox' ? 2
            : this.connectedView === 'consolidation' ? 3
                : this.connectedView === 'sa-comparison' ? 4 : 1;
        let subtitle = this.connectedView === 'inbox'
            ? 'Paso 2 · Bandeja de borradores'
            : this.connectedView === 'consolidation'
                ? 'Consolidar Minis'
                : this.connectedView === 'sa-comparison'
                    ? 'Comparar con SA'
                    : 'Paso 1 · Transferir desde Mini';
        let chip = this.connectedView === 'inbox'
            ? 'BANDEJA'
            : this.connectedView === 'consolidation'
                ? 'CONSOLIDAR'
                : this.connectedView === 'sa-comparison'
                    ? 'COMPARAR'
                    : 'TRANSFERIR';
        let topbarStep = connectedStep;
        let topbarTotal = 4;
        let topbarProgress = null;
        if (this.connectedView === 'consolidation' || this.connectedView === 'sa-comparison') {
            const isMiniStage = this.connectedView === 'consolidation';
            const singleMiniReview = isMiniStage && this.getConnectedMiniSourceCount() === 1;
            const stageLabel = isMiniStage
                ? (singleMiniReview ? 'Revisar asistencia' : 'Consolidar Minis')
                : 'Comparar con SA';
            const dates = this.multiDayResolver?.workDates || this.consolidatedResult?.workDates || [];
            const totalDays = Array.isArray(dates) ? dates.length : 0;
            if (totalDays > 0) {
                const currentDay = Math.max(1, Math.min(this.consolidationDayIndex + 1, totalDays));
                const dayText = `Día ${currentDay} de ${totalDays}`;
                const currentWorkDateIso = Array.isArray(dates) ? (dates[this.consolidationDayIndex] || dates[currentDay - 1] || '') : '';
                const centerWorkDate = currentWorkDateIso ? (displayDate(currentWorkDateIso) || currentWorkDateIso) : '';
                subtitle = `${stageLabel} · ${dayText}`;
                chip = isMiniStage ? (singleMiniReview ? 'REVISAR' : 'CONSOLIDAR') : 'COMPARAR';
                topbarStep = currentDay;
                topbarTotal = totalDays;
                topbarProgress = {
                    stepText: dayText,
                    stepAriaLabel: subtitle,
                    now: currentDay,
                    min: 1,
                    max: totalDays,
                    ariaLabel: subtitle,
                    centerDate: centerWorkDate,
                    dayText
                };
            } else {
                subtitle = stageLabel;
                chip = isMiniStage ? (singleMiniReview ? 'REVISAR' : 'CONSOLIDAR') : 'COMPARAR';
                topbarProgress = {
                    stepText: stageLabel,
                    stepAriaLabel: subtitle,
                    now: 1,
                    min: 1,
                    max: 1,
                    ariaLabel: subtitle
                };
            }
        }
        section.append(renderTopbar(topbarStep, topbarTotal, 'Importar asistencia desde Mini', subtitle, chip, () => this.close(), topbarProgress));
        const content = element('div', null, { className: 'mini-import-content-gutter' });
        if (this.connectedView === 'request') content.append(this.renderModeTabs());

        // 1. Linked Mini selection
        const selectionSection = element('div', null, { className: 'mini-import-connected-section', dataset: { miniConnectedSelection: '' } });
        const selectLabel = element('label', 'Seleccionar Mini vinculado:', { htmlFor: `mini-connected-${this.controlId}` });
        const selector = element('select', null, {
            id: `mini-connected-${this.controlId}`,
            className: 'mini-import-select',
            dataset: { miniConnectedSelector: '' }
        });

        if (this.linkedMinis.length > 0) {
            const defaultOpt = element('option', 'Todos los Minis vinculados', {
                value: '',
                selected: this.selectedMiniId === ''
            });
            selector.append(defaultOpt);
            this.linkedMinis.forEach(mini => {
                const opt = element('option', humanMiniLabel(mini), {
                    value: mini.id || mini.deviceId,
                    selected: Boolean(this.selectedMiniId) && (mini.id || mini.deviceId) === this.selectedMiniId
                });
                selector.append(opt);
            });
        } else {
            const noMinisOpt = element('option', 'No hay Minis vinculados en esta sesión', { value: '', disabled: true, selected: true });
            selector.append(noMinisOpt);
        }
        selector.addEventListener('change', (e) => {
            this.selectedMiniId = e.target.value;
            this.render();
        });

        const hint = element('p', 'Vincula dispositivos Mini desde Ajustes P2P para transferencia directa.', {
            className: 'mini-import-hint',
            dataset: { miniConnectedHint: '' }
        });
        selectionSection.append(selectLabel, selector, hint);
        if (this.linkedMinis.length > 0) {
            const linkedTechnical = this.linkedMinis.map(mini => {
                const human = humanMiniLabel(mini);
                const technicalId = mini.deviceId || mini.id || mini.peerId || '';
                return technicalId ? `${human} · ID: ${technicalId}` : '';
            });
            const linkedDetails = technicalDetailsDisclosure(linkedTechnical);
            if (linkedDetails) selectionSection.append(linkedDetails);
        }

        // 2. Day / Range controls + Grouping mode
        const dateSection = element('div', null, { className: 'mini-import-date-controls', dataset: { miniDateControls: '' } });
        const groupingToggle = element('div', null, { className: 'mini-import-grouping-toggle', dataset: { miniGroupingToggle: '' } });

        const dayGroupingBtn = actionButton('Por día', 'set-grouping-day');
        if (this.groupingMode === 'day') dayGroupingBtn.classList.add('is-active');
        dayGroupingBtn.dataset.miniGrouping = 'day';
        dayGroupingBtn.addEventListener('click', () => this.setGroupingMode('day'));

        const periodGroupingBtn = actionButton('Por período', 'set-grouping-period');
        if (this.groupingMode === 'period') periodGroupingBtn.classList.add('is-active');
        periodGroupingBtn.dataset.miniGrouping = 'period';
        periodGroupingBtn.addEventListener('click', () => this.setGroupingMode('period'));

        groupingToggle.append(dayGroupingBtn, periodGroupingBtn);

        const dateFields = element('div', null, { className: 'mini-import-date-fields' });
        if (this.groupingMode === 'day') {
            const dayLabel = element('label', 'Fecha de asistencia:', { htmlFor: `mini-date-${this.controlId}` });
            const dayInput = element('input', null, {
                type: 'date',
                id: `mini-date-${this.controlId}`,
                value: this.connectedDate,
                dataset: { miniDateInput: '' }
            });
            dayInput.addEventListener('input', (e) => {
                this.connectedDate = e.target.value;
            });
            dateFields.append(dayLabel, dayInput);
        } else {
            const startLabel = element('label', 'Desde:', { htmlFor: `mini-start-${this.controlId}` });
            const startInput = element('input', null, {
                type: 'date',
                id: `mini-start-${this.controlId}`,
                value: this.connectedRangeStart,
                dataset: { miniRangeStart: '' }
            });
            startInput.addEventListener('input', (e) => {
                this.connectedRangeStart = e.target.value;
            });

            const endLabel = element('label', 'Hasta:', { htmlFor: `mini-end-${this.controlId}` });
            const endInput = element('input', null, {
                type: 'date',
                id: `mini-end-${this.controlId}`,
                value: this.connectedRangeEnd,
                dataset: { miniRangeEnd: '' }
            });
            endInput.addEventListener('input', (e) => {
                this.connectedRangeEnd = e.target.value;
            });

            dateFields.append(startLabel, startInput, endLabel, endInput);
        }

        const actionsContainer = element('div', null, { className: 'mini-import-connected-actions' });

        const fetchBtn = actionButton(
            this.isFetchingConnected ? 'Transfiriendo...' : (this.connectionState === 'error' ? 'Reintentar transferencia' : 'Transferir asistencia desde Mini'),
            'fetch-connected',
            this.isFetchingConnected
        );
        fetchBtn.classList.add('mini-import-action-primary');
        fetchBtn.addEventListener('click', () => this.handleFetchConnected());
        actionsContainer.append(fetchBtn);

        if (this.isFetchingConnected) {
            const cancelBtn = actionButton('Cancelar', 'cancel-fetch');
            cancelBtn.classList.add('mini-import-cancel-btn');
            cancelBtn.dataset.miniAction = 'cancel-fetch';
            cancelBtn.addEventListener('click', () => this.handleCancelFetch());
            actionsContainer.append(cancelBtn);
        }

        if (!this.isFetchingConnected && this.failedMiniTargets.length > 0) {
            const retryBtn = actionButton(
                'Reintentar transferencia',
                'retry-failed'
            );
            retryBtn.classList.add('mini-import-retry-btn');
            retryBtn.dataset.miniAction = 'retry-failed';
            retryBtn.setAttribute('aria-label', `Reintentar transferencia, ${this.failedMiniTargets.length} pendientes`);
            retryBtn.append(renderCountBadge(this.failedMiniTargets.length, { label: 'pendientes', tone: 'warn' }));
            retryBtn.addEventListener('click', () => this.handleRetryFailed());
            actionsContainer.append(retryBtn);
        }

        dateSection.append(groupingToggle, dateFields, actionsContainer);

        if (this.transportStatusMessage) {
            const noticeClasses = ['mini-import-transport-notice'];
            if (this.connectionState && this.connectionState !== 'idle') {
                noticeClasses.push(`is-${this.connectionState}`);
            }
            const statusMsg = element('div', this.transportStatusMessage, {
                className: noticeClasses.join(' '),
                dataset: { miniTransportSeam: '' }
            });
            dateSection.append(statusMsg);
        }

        // Target progress list for all-Mini requests
        if (!this.selectedMiniId && this.linkedMinis.length > 0) {
            const progressList = element('div', null, {
                className: 'mini-import-peer-progress-list',
                dataset: { miniPeerProgressList: '' }
            });

            this.linkedMinis.forEach(mini => {
                const peerId = mini.id || mini.peerId || mini.deviceId;
                const progress = this.peerProgress.get(peerId);
                const currentState = progress?.state || 'pending';
                const displayName = humanMiniLabel(mini);
                const lastSeenText = `Última vez: ${formatMiniDate(mini.lastSeenAt)}`;

                const row = element('div', null, {
                    className: 'mini-import-peer-progress-row',
                    dataset: { miniPeerRow: peerId }
                });

                const nameWrap = element('div', null, {
                    className: 'mini-import-peer-progress-name',
                    dataset: { miniPeerName: peerId }
                });
                const nameTitle = element('strong', displayName);
                const lastSeenEl = element('div', lastSeenText, {
                    className: 'mini-import-peer-info-meta',
                    dataset: { miniPeerLastSeen: peerId }
                });
                nameWrap.append(nameTitle, lastSeenEl);

                const statusBadge = element('span', this.getStateLabel(currentState), {
                    className: `mini-import-peer-progress-status ${this.getStateClass(currentState)}`.trim(),
                    dataset: {
                        miniPeerStatus: peerId,
                        miniPeerState: currentState
                    }
                });

                row.append(nameWrap, statusBadge);

                if (!this.isFetchingConnected && (currentState === 'error' || currentState === 'timeout')) {
                    const peerRetryBtn = actionButton('Reintentar', `retry-peer-${peerId}`);
                    peerRetryBtn.classList.add('mini-import-peer-retry-btn');
                    peerRetryBtn.dataset.miniAction = 'retry-peer';
                    peerRetryBtn.dataset.miniTargetPeerId = peerId;
                    peerRetryBtn.addEventListener('click', () => {
                        this.handleFetchConnected({ targetMiniIds: [peerId] });
                    });
                    row.append(peerRetryBtn);
                }

                progressList.append(row);
            });

            dateSection.append(progressList);
        }

        // 3. Saved Draft List
        const draftsSection = element('div', null, { className: 'mini-import-saved-drafts', dataset: { miniSavedDrafts: '' } });
        const draftsHeader = element('div', null, { className: 'mini-import-drafts-header' });
        draftsHeader.append(element('h3', 'Borradores guardados en bandeja'));

        const refreshBtn = actionButton('Actualizar bandeja', 'refresh-drafts');
        refreshBtn.addEventListener('click', async () => {
            if (this.inboxStore) {
                this.savedDrafts = await this.inboxStore.list(
                    this.saProjectId ? { saProjectId: this.saProjectId } : null
                );
                this.render();
            }
        });
        draftsHeader.append(refreshBtn);
        draftsSection.append(draftsHeader);

        const allVersionGroups = this.getVersionGroups();
        const counts = {
            all: allVersionGroups.length,
            new: allVersionGroups.filter(group => group.current?.status === 'pending').length,
            notIncorporated: allVersionGroups.filter(group => !isIncorporatedDraft(group.current)).length,
            incorporated: allVersionGroups.filter(group => isIncorporatedDraft(group.current)).length
        };
        const filterBar = element('div', null, { className: 'mini-import-draft-filters', dataset: { miniDraftFilters: '' } });
        const statusLabelWrap = element('label', null, { className: 'mini-import-draft-filter' });
        statusLabelWrap.append(element('span', 'Estado'));
        const statusSelect = element('select', null, {
            className: 'mini-import-select',
            value: this.draftStatusFilter,
            dataset: { miniDraftStatusFilter: '' },
            'aria-label': 'Filtrar borradores por estado'
        });
        [
            ['all', `Todos (${counts.all})`],
            ['new', `Nuevos (${counts.new})`],
            ['not-incorporated', `No incorporados (${counts.notIncorporated})`],
            ['incorporated', `Incorporados (${counts.incorporated})`]
        ].forEach(([value, label]) => statusSelect.append(element('option', label, { value })));
        statusSelect.value = this.draftStatusFilter;
        statusSelect.addEventListener('change', () => this.setDraftStatusFilter(statusSelect.value));
        statusLabelWrap.append(statusSelect);

        const sortLabelWrap = element('label', null, { className: 'mini-import-draft-filter' });
        sortLabelWrap.append(element('span', 'Ordenar por'));
        const sortSelect = element('select', null, {
            className: 'mini-import-select',
            value: this.draftSortMode,
            dataset: { miniDraftSort: '' },
            'aria-label': 'Ordenar borradores'
        });
        sortSelect.append(
            element('option', 'Fecha del día', { value: 'workDate' }),
            element('option', 'Fecha de actualización', { value: 'updatedAt' })
        );
        sortSelect.value = this.draftSortMode;
        sortSelect.addEventListener('change', () => this.setDraftSortMode(sortSelect.value));
        sortLabelWrap.append(sortSelect);
        filterBar.append(statusLabelWrap, sortLabelWrap);
        draftsSection.append(filterBar);

        if (this.completionStatusMessage) {
            draftsSection.append(element('div', this.completionStatusMessage, {
                className: 'mini-import-completion-message',
                role: 'status'
            }));
        }

        if (!allVersionGroups.length) {
            draftsSection.append(
                element('p', 'No hay borradores guardados en la bandeja de entrada.', {
                    className: 'mini-import-empty-drafts', dataset: { miniEmptyDrafts: '' }
                })
            );
        } else {
            const renderGroupCard = (group) => {
                const draft = group.current;
                const original = group.original;
                const incorporated = isIncorporatedDraft(draft);
                const selectedId = group.selected?.submissionId || draft?.submissionId;
                const isChecked = !incorporated && [original, draft].some(item => item?.submissionId && this.selectedDraftIds.has(item.submissionId));
                const itemEl = element('div', null, {
                    className: `mini-import-draft-card mini-import-version-card${incorporated ? ' is-incorporated' : ''}`,
                    dataset: { miniDraftItem: draft.submissionId, miniDraftSeries: group.seriesKey, miniDraftState: incorporated ? 'incorporated' : draft.status || 'pending' }
                });
                const checkbox = element('input', null, { type: 'checkbox', checked: isChecked, disabled: incorporated, dataset: { miniDraftCheckbox: draft.submissionId } });
                checkbox.addEventListener('change', () => this.toggleVersionGroupSelection(group, checkbox.checked));
                const info = element('div', null, { className: 'mini-import-draft-info' });
                const sourceName = humanDraftSourceLabel(draft);
                const statusLabel = draft.status === 'pending' ? 'Nuevo' : draft.status === 'reviewed' ? 'No incorporado' : incorporated ? 'Incorporado' : draft.status || 'No incorporado';
                const headline = element('div', null, { className: 'mini-import-draft-title' });
                headline.append(element('strong', displayDate(draft.workDate) || draft.workDate), element('span', sourceName, { className: 'mini-import-draft-source' }));
                const meta = element('div', null, { className: 'mini-import-draft-meta' });
                meta.append(
                    element('span', `${draft.sourceSnapshot?.rows?.length || 0} empleado${draft.sourceSnapshot?.rows?.length === 1 ? '' : 's'}`),
                    element('span', statusLabel, { className: `mini-import-draft-status is-${draft.status || 'pending'}${incorporated ? ' is-incorporated' : ''}`, dataset: draft.status === 'pending' ? { miniDraftNew: '' } : {} })
                );
                if (group.updateCount > 0) meta.append(element('span', `Actualizado ${group.updateCount} ${group.updateCount === 1 ? 'vez' : 'veces'}`));
                info.append(headline, meta);
                const draftDetails = technicalDetailsDisclosure(draftTechnicalLines(draft));
                if (draftDetails) info.append(draftDetails);

                if (original?.submissionId !== draft?.submissionId) {
                    const choices = element('div', null, { className: 'mini-import-version-choices', dataset: { miniVersionChoices: group.seriesKey } });
                    const radioName = `mini-version-${this.controlId}-${group.seriesKey.replace(/[^a-z0-9_-]/gi, '-')}`;
                    [[original, 'Original'], [draft, 'Actual']].forEach(([candidate, label]) => {
                        const choice = element('label', null, { className: 'mini-import-version-choice' });
                        const radio = element('input', null, { type: 'radio', name: radioName, value: candidate.submissionId, checked: selectedId === candidate.submissionId, disabled: incorporated });
                        radio.addEventListener('change', () => { if (radio.checked) this.selectVersionForGroup(group, candidate); });
                        const captured = formatMiniDate(candidate.sourceSnapshot?.capturedAt || candidate.receivedAt);
                        choice.append(radio, element('span', `${label} · ${captured}`));
                        choices.append(choice);
                    });
                    info.append(choices);
                    const diff = group.diff;
                    const changes = element('details', null, { className: 'mini-import-version-diff', dataset: { miniVersionDiff: group.seriesKey } });
                    changes.append(element('summary', versionDiffSummaryText(diff)));
                    const detailsList = element('div', null, { className: 'mini-import-version-diff-list' });
                    if (diff?.details?.length) diff.details.forEach(detail => detailsList.append(element('div', versionDetailText(detail), { className: 'mini-import-version-diff-row' })));
                    else detailsList.append(element('div', 'La captura cambió, pero no hay diferencias de asistencia ni de estado.', { className: 'mini-import-version-diff-row' }));
                    changes.append(detailsList);
                    info.append(changes);
                }
                itemEl.append(checkbox, info);
                return itemEl;
            };
            const selectableGroups = this.getSelectableVisibleGroups();
            const allSelected = this.isAllVisibleSelected();
            const toggleAllBtn = actionButton(allSelected ? 'Deseleccionar todo' : 'Seleccionar todo', 'toggle-select-all', selectableGroups.length === 0);
            toggleAllBtn.classList.add('mini-import-select-all-btn');
            toggleAllBtn.dataset.miniSelectAll = '';
            toggleAllBtn.setAttribute('aria-label', allSelected ? 'Deseleccionar todo' : 'Seleccionar todo');
            toggleAllBtn.addEventListener('click', () => this.toggleSelectAllVisible());
            draftsSection.append(toggleAllBtn);
            const listEl = element('div', null, { className: 'mini-import-draft-list', dataset: { miniDraftList: '' } });
            const dateSections = this.getVisibleDateSections();
            dateSections.forEach(section => {
                const sectionEl = element('section', null, {
                    className: 'mini-import-date-section',
                    dataset: { miniDateSection: section.workDate }
                });
                const header = element('h4', `${section.displayDate} (${section.groups.length} fuente${section.groups.length === 1 ? '' : 's'})`, {
                    className: 'mini-import-date-title',
                    dataset: { miniDateTitle: section.workDate }
                });
                sectionEl.append(header);
                section.groups.forEach(group => sectionEl.append(renderGroupCard(group)));
                listEl.append(sectionEl);
            });
            if (!dateSections.length) {
                listEl.append(element('p', 'No hay borradores que coincidan con este filtro.', { className: 'mini-import-empty-drafts', dataset: { miniEmptyFilteredDrafts: '' } }));
            }
            draftsSection.append(listEl);
            const consolidateBtn = actionButton('Consolidar selecciones', 'consolidate-drafts', this.selectedDraftIds.size === 0);
            consolidateBtn.classList.add('mini-import-action-primary');
            consolidateBtn.setAttribute('aria-label', `Consolidar selecciones, ${this.selectedDraftIds.size} seleccionados`);
            consolidateBtn.append(renderCountBadge(this.selectedDraftIds.size, { label: 'seleccionados', tone: 'accent' }));
            consolidateBtn.addEventListener('click', () => { void this.consolidateSelectedDrafts(); });
            draftsSection.append(consolidateBtn);
        }

        // 4. Connected wizard navigation: request -> inbox -> consolidation.
        // Each view owns the body instead of stacking every stage into one long screen.
        if (this.connectedView === 'request') {
            const inboxCard = element('section', null, {
                className: 'mini-import-inbox-entry-card',
                dataset: { miniInboxEntry: '' }
            });
            const inboxCopy = element('div', null, { className: 'mini-import-inbox-entry-copy' });
            inboxCopy.append(
                element('h3', 'Bandeja de borradores'),
                element('p', this.getVersionGroups().length
                    ? `${this.getVersionGroups().length} fuente${this.getVersionGroups().length === 1 ? '' : 's'}/día guardada${this.getVersionGroups().length === 1 ? '' : 's'} para revisar cuando quieras.`
                    : 'Las transferencias recibidas se guardan aquí sin aplicar nada en SA.')
            );
            const openInboxBtn = actionButton(
                'Revisar borradores',
                'open-connected-inbox'
            );
            openInboxBtn.classList.add('mini-import-action-primary');
            openInboxBtn.setAttribute('aria-label', `Revisar borradores, ${this.getVersionGroups().length} pendientes`);
            openInboxBtn.append(renderCountBadge(this.getVersionGroups().length, { label: 'borradores pendientes', tone: 'accent' }));
            openInboxBtn.addEventListener('click', () => { void this.openConnectedInbox(); });
            inboxCard.append(inboxCopy, openInboxBtn);
            content.append(selectionSection, dateSection, inboxCard);
            section.append(content);
            return section;
        }

        if (this.connectedView === 'inbox') {
            const nav = element('div', null, { className: 'mini-import-connected-nav' });
            const back = actionButton('Volver a transferir', 'back-connected-request');
            back.classList.add('mini-import-action-secondary');
            back.addEventListener('click', () => this.openConnectedRequest());
            nav.append(back, element('p', 'Selecciona uno o varios borradores. Nada se aplica en SA hasta consolidar y comparar.', {
                className: 'mini-import-hint'
            }));
            content.append(nav);
            if (this.resumableConsolidation) {
                const resume = element('section', null, { className: 'mini-import-resume-card', dataset: { miniResumeConsolidation: this.resumableConsolidation.consolidationId } });
                const completed = this.resumableConsolidation.completedDays?.length || 0;
                const total = this.resumableConsolidation.workDates?.length || 0;
                const label = this.resumableConsolidation.status === 'resolving'
                    ? `Consolidación Mini pendiente · ${completed}/${total} días completados`
                    : 'Consolidado Mini revisado · pendiente de comparar/aplicar en SA';
                resume.append(element('strong', 'Continuar consolidación guardada'), element('p', label));
                const resumeBtn = actionButton('Continuar', 'resume-consolidation');
                resumeBtn.classList.add('mini-import-action-primary');
                resumeBtn.addEventListener('click', () => { void this.resumeConsolidation(); });
                const discardBtn = actionButton('Descartar consolidado', 'discard-consolidation');
                discardBtn.classList.add('mini-import-action-secondary');
                discardBtn.addEventListener('click', () => { void this.discardResumableConsolidation(); });
                resume.append(resumeBtn, discardBtn);
                content.append(resume);
            }
            content.append(draftsSection);
            section.append(content);
            return section;
        }

        if (this.consolidatedResult || this.textComparison) {
            content.append(this.renderConsolidationSkeleton());
        } else {
            content.append(element('div', 'No hay una consolidación activa. Vuelve a la bandeja y selecciona borradores.', {
                className: 'mini-import-empty-drafts'
            }));
        }
        section.append(content);
        return section;
    }

    formatConnectedHours(normalHours, overtimeHours, { status = null, rosterStatus = null, missingRoster = false } = {}) {
        if (missingRoster) return 'No existe en este Mini';
        const normal = Number(normalHours || 0);
        const overtime = Number(overtimeHours || 0);
        const total = normal + overtime;
        if (rosterStatus === 'paused' && total === 0) return 'Pausado · 0h';
        if (status === 'unmarked' && total === 0) return '0h · Sin asistencia';
        if (overtime > 0) return `${total}h · ${normal} normales + ${overtime} extra`;
        return `${total}h`;
    }

    connectedConflictLabel(item) {
        const reasons = new Set(item?.conflictReasons || []);
        if (reasons.has('coverage_conflict')) return 'Conflicto de cobertura';
        if (reasons.has('roster_status_conflict')) return 'Conflicto de estado';
        if (reasons.has('attendance_status_conflict') || reasons.has('hours_conflict')) return 'Conflicto de asistencia';
        return item?.status === 'identity_conflict' ? 'Identidad no resuelta' : 'Conflicto';
    }

    isConsolidationRowPending(item, dayState, isMiniStage) {
        if (!item) return false;
        if (isMiniStage) {
            if (item.status !== 'resolved') return true;
            // Keep explicitly chosen rows visible until the day is confirmed so the
            // decision remains inspectable/changeable (live selection state).
            const hasVisibleSourceChoice = Array.isArray(item.sources) && item.sources.length > 1 &&
                (item.resolutionSource || Array.isArray(item.conflictingHours));
            if (hasVisibleSourceChoice) return true;
            return false;
        }
        if (!item.saEmployeeId || item.status === 'identity_conflict' || item.status === 'conflict') return true;
        const conflictRow = dayState?.conflictPlan?.rows?.find(row => row.employeeId === item.saEmployeeId);
        if (!conflictRow) return item.status !== 'resolved';
        // A safe keep-current default remains visible so the user can switch to Mini,
        // even though it no longer blocks applying the day.
        if (conflictRow.decision?.defaulted === true) return true;
        if (Array.isArray(conflictRow.blockers) && conflictRow.blockers.length > 0) return true;
        if (conflictRow.decision?.acknowledged !== true) return true;
        return false;
    }

    partitionConsolidationDayItems(group, dayState, isMiniStage) {
        const pending = [];
        const resolved = [];
        for (const item of (group?.items || [])) {
            if (this.isConsolidationRowPending(item, dayState, isMiniStage)) pending.push(item);
            else resolved.push(item);
        }
        return { pending, resolved };
    }

    isResolvedSectionExpanded(workDate) {
        return this.resolvedRowsExpanded?.get(workDate) === true;
    }

    toggleResolvedSection(workDate) {
        if (!this.resolvedRowsExpanded) this.resolvedRowsExpanded = new Map();
        const next = !this.isResolvedSectionExpanded(workDate);
        this.resolvedRowsExpanded.set(workDate, next);
        this.render();
    }

    getSafeBulkSaCandidates(group, dayState) {
        if (!group || !dayState?.conflictPlan) return [];
        const rowsByEmployee = new Map(
            (dayState.conflictPlan.rows || []).map(row => [row.employeeId, row])
        );
        return (group.items || []).filter(item => {
            const conflictRow = rowsByEmployee.get(item.saEmployeeId);
            return isSafeBulkSaConflict(item, conflictRow, this.employees);
        });
    }

    applySafeBulkForDay(workDate, action) {
        if (!this.multiDayResolver || typeof this.multiDayResolver.resolveDaySafeBulkConflicts !== 'function') return;
        try {
            this.multiDayResolver.resolveDaySafeBulkConflicts(workDate, action);
        } catch (err) {
            console.error('Error applying day bulk action:', err);
            return;
        }
        this.render();
    }

    clearResolvedRowsExpansion() {
        if (this.resolvedRowsExpanded) this.resolvedRowsExpanded.clear();
    }

    buildSaBulkActions(group, dayState) {
        const safeCandidates = this.getSafeBulkSaCandidates(group, dayState);
        if (!safeCandidates.length) return null;
        const bar = element('div', null, {
            className: 'mini-sa-bulk-actions',
            dataset: { miniSaBulkActions: group.workDate }
        });
        bar.append(element('span', `Acción para ${safeCandidates.length} diferencia${safeCandidates.length === 1 ? '' : 's'}:`, { className: 'mini-control-label' }));
        const useBtn = actionButton('Usar Mini en cambios', 'bulk-use-mini');
        useBtn.classList.add('mini-sa-choice-button');
        useBtn.dataset.miniDate = group.workDate;
        useBtn.dataset.miniSaBulk = 'use';
        useBtn.addEventListener('click', () => this.applySafeBulkForDay(group.workDate, 'use_imported'));
        const keepBtn = actionButton('Conservar actuales', 'bulk-keep-sa');
        keepBtn.classList.add('mini-sa-choice-button', 'is-selected');
        keepBtn.setAttribute('aria-pressed', 'true');
        keepBtn.dataset.miniDate = group.workDate;
        keepBtn.dataset.miniSaBulk = 'keep';
        keepBtn.addEventListener('click', () => this.applySafeBulkForDay(group.workDate, 'keep_existing'));
        bar.append(useBtn, keepBtn);
        return bar;
    }

    buildResolvedToggle(group, resolvedCount, expanded) {
        const wrap = element('div', null, {
            className: 'mini-resolved-toggle-wrap',
            dataset: { miniResolvedWrap: group.workDate }
        });
        const toggle = actionButton(
            `${resolvedCount} resuelto${resolvedCount === 1 ? '' : 's'} · ${expanded ? 'Ocultar' : 'Mostrar'}`,
            'toggle-resolved-rows'
        );
        toggle.classList.add('mini-import-action-secondary', 'mini-resolved-toggle');
        toggle.dataset.miniDate = group.workDate;
        toggle.dataset.miniResolvedToggle = group.workDate;
        toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggle.addEventListener('click', () => this.toggleResolvedSection(group.workDate));
        wrap.append(toggle);
        return wrap;
    }

    renderTextComparisonHours(item, reportedHours) {
        const hours = element('div', null, { className: 'mini-text-row-hours' });
        const reported = element('div', null, { className: 'mini-text-row-hour' });
        reported.append(element('span', 'Horas de Mini'), reportedHours);
        hours.append(reported);
        if (item.adjustedAllocation) {
            const { normalHours, overtimeHours } = item.adjustedAllocation;
            const adjusted = element('div', null, {
                className: 'mini-text-row-hour is-adjusted',
                dataset: { miniAdjustedAllocation: '' }
            });
            adjusted.append(
                element('span', 'Horas para SA'),
                element('strong', this.formatConnectedHours(normalHours, overtimeHours), { className: 'mini-row-hours' })
            );
            hours.append(adjusted);
        }
        return hours;
    }

    renderConsolidationSkeleton() {
        const container = element('div', null, {
            className: 'mini-import-consolidation-skeleton',
            dataset: { miniConsolidationSkeleton: '' }
        });

        const isMiniStage = this.multiDayResolver?.stage === 'mini';
        const isSaStage = this.multiDayResolver?.stage === 'sa';
        const singleMiniReview = isMiniStage && this.getConnectedMiniSourceCount() === 1;
        const summary = this.textComparison ? this.textComparison.summary : isMiniStage && this.multiDayResolver
            ? this.multiDayResolver.getMiniProgressSnapshot().summary
            : (this.consolidatedResult?.summary || {
                totalItems: 0, resolvedCount: 0, hoursConflictCount: 0, unresolvedIdentityCount: 0
            });
        const badges = element('div', null, {
            className: 'mini-consolidation-summary-badges',
            dataset: { miniExecutiveStatus: '' },
            role: 'status'
        });
        const appendPositiveBadge = (value, label, className) => {
            const count = Number(value || 0);
            if (count <= 0) return;
            badges.append(summaryTile(label, count, className));
        };
        appendPositiveBadge(summary.totalItems, 'Total', 'mini-badge-total');
        appendPositiveBadge(summary.resolvedCount, 'Resueltos', 'mini-badge-resolved');
        appendPositiveBadge(summary.hoursConflictCount, singleMiniReview ? 'Conflictos de asistencia' : 'Conflictos entre Minis', 'mini-badge-conflict');
        appendPositiveBadge(summary.unresolvedIdentityCount, 'Identidades no resueltas', 'mini-badge-unresolved');

        if (this.multiDayResolver) {
            const multiSummary = this.multiDayResolver.getMultiDaySummary();
            if (isMiniStage) {
                const reviewedDays = this.multiDayResolver.completedMiniDates?.size || 0;
                if (reviewedDays > 0) {
                    badges.append(summaryTile('Días revisados', `${reviewedDays}/${multiSummary.totalDays}`, 'mini-badge-ready-days'));
                }
            } else {
                appendPositiveBadge(multiSummary.readyDaysCount, 'Días listos', 'mini-badge-ready-days');
                appendPositiveBadge(multiSummary.appliedDaysCount, 'Días aplicados', 'mini-badge-applied-days');
            }
        }

        // La conciliación conectada siempre se pagina por día. El modo por período
        // sólo controla la solicitud/agrupación de entrada, no la resolución humana.
        const grouped = this.multiDayResolver
            ? this.multiDayResolver.getConsolidatedView('day')
            : groupConsolidatedAttendance(this.consolidatedResult, 'day');
        const groupsContainer = element('div', null, { className: 'mini-consolidation-groups' });

        if (grouped.mode === 'day') {
            const totalDays = grouped.groups.length;
            if (totalDays > 0) this.consolidationDayIndex = Math.max(0, Math.min(this.consolidationDayIndex, totalDays - 1));
            const visibleGroups = totalDays ? [grouped.groups[this.consolidationDayIndex]] : [];
            if (totalDays) {
                groupsContainer.append(element('div', `Día ${this.consolidationDayIndex + 1} de ${totalDays}`, {
                    className: 'mini-consolidation-day-counter',
                    dataset: { miniDayCounter: '' }
                }));
            }
            visibleGroups.forEach(group => {
                const groupEl = element('div', null, { className: 'mini-consolidation-group-card' });
                const headerEl = element('div', null, { className: 'mini-consolidation-group-header' });
                headerEl.append(
                    element('h4', `${displayDate(group.workDate)} · ${group.items.length} trabajadores`)
                );

                const dayState = this.multiDayResolver ? this.multiDayResolver.getDayState(group.workDate) : null;
                if (dayState) {
                    const hasIdentityBlocker = Array.isArray(dayState.stageABlockers) &&
                        dayState.stageABlockers.includes('missing_sa_employee_id');
                    const statusText = dayState.status === 'mini_day_completed'
                        ? (singleMiniReview ? 'Día revisado' : 'Día consolidado')
                        : dayState.status === 'mini_day_ready'
                            ? (singleMiniReview ? 'Listo para confirmar' : 'Listo para completar')
                            : dayState.status === 'applied'
                                ? 'Aplicado'
                                : dayState.status === 'ready'
                                    ? 'Listo para aplicar'
                                    : dayState.status === 'stage_b_conflict'
                                        ? 'Cambio por revisar'
                                        : singleMiniReview
                                            ? (hasIdentityBlocker ? 'Identidad no resuelta' : 'Revisión pendiente')
                                            : 'Conflicto entre Minis';
                    headerEl.append(element('span', statusText, {
                        className: `mini-day-status is-${dayState.status}`,
                        dataset: { miniDayStatus: dayState.status, miniDayDate: group.workDate }
                    }));

                    if (!isMiniStage) {
                        const applyDayBtn = actionButton('Aplicar este día', 'apply-day', !dayState.canApply);
                        applyDayBtn.dataset.miniDate = group.workDate;
                        applyDayBtn.addEventListener('click', async () => {
                            try {
                                const gate = this.textComparison ? true : this.guardMiniImportDates([group.workDate]);
                                if (gate !== true && !(await gate)) return;
                                await this.multiDayResolver.applyDay(group.workDate);
                                this.render();
                            } catch (err) {
                                console.error('Error applying day:', err);
                                window.showNotification?.(
                                    'No se pudo aplicar este día. La asistencia no fue modificada.',
                                    'error'
                                );
                            }
                        });
                        headerEl.append(applyDayBtn);
                    }
                }
                groupEl.append(headerEl);

                if (isMiniStage && this.multiDayResolver) {
                    const sourceMap = new Map();
                    let hasCrossMiniChoice = false;
                    group.items.forEach(item => {
                        if (Array.isArray(item.sources) && item.sources.length > 1) hasCrossMiniChoice = true;
                        (item.sources || []).forEach(source => {
                            if (!source?.deviceId || source.missingRoster === true) return;
                            if (!sourceMap.has(source.deviceId)) {
                                sourceMap.set(source.deviceId, humanSourceLabel(source));
                            }
                        });
                    });
                    if (hasCrossMiniChoice && sourceMap.size > 0) {
                        const quickActions = element('div', null, {
                            className: 'mini-day-source-actions',
                            dataset: { miniDaySourceActions: group.workDate }
                        });
                        quickActions.append(element('span', 'Acción rápida para este día:', { className: 'mini-control-label' }));
                        sourceMap.forEach((sourceName, deviceId) => {
                            const useSourceBtn = actionButton(`Usar todo de ${sourceName}`, 'use-day-source');
                            useSourceBtn.dataset.miniDate = group.workDate;
                            useSourceBtn.dataset.miniDeviceId = deviceId;
                            useSourceBtn.addEventListener('click', async () => {
                                this.multiDayResolver.resolveDayFromSource(group.workDate, deviceId);
                                await this.persistMiniProgress();
                                this.render();
                            });
                            quickActions.append(useSourceBtn);
                        });
                        groupEl.append(quickActions);
                    }
                }

                if (!isMiniStage && dayState?.conflictPlan) {
                    const bulkBar = this.buildSaBulkActions(group, dayState);
                    if (bulkBar) groupEl.append(bulkBar);
                }
                const __partition = this.partitionConsolidationDayItems(group, dayState, isMiniStage);
                const __showResolvedToggle = __partition.pending.length > 0 && __partition.resolved.length > 0;
                const __resolvedExpanded = this.isResolvedSectionExpanded(group.workDate);
                const __displayItems = !__showResolvedToggle
                    ? [...__partition.pending, ...__partition.resolved]
                    : (__resolvedExpanded ? [...__partition.pending, ...__partition.resolved] : [...__partition.pending]);
                const itemsList = element('div', null, { className: 'mini-consolidation-items-list' });
                __displayItems.forEach(item => {
                    const rowEl = element('div', null, {
                        className: `mini-consolidation-row is-${item.status}${singleMiniReview ? ' is-single-mini-review' : ''}`,
                        dataset: { miniConsolidationItem: item.id }
                    });
                    const textActions = this.textComparison ? element('div', null, { className: 'mini-text-row-actions' }) : null;
                    const secondaryActions = textActions && element('div', null, { className: 'mini-text-row-secondary' });
                    const statusLabel = this.connectedConflictLabel(item);
                    const humanSources = Array.isArray(item.sources)
                        ? [...new Set(item.sources.map(humanSourceLabel).filter(Boolean))]
                        : [];
                    const sourcesText = humanSources.join(', ');
                    const hideRepeatedIdentityStatus = singleMiniReview &&
                        (item.status === 'identity_conflict' || !item.saEmployeeId);
                    if (hideRepeatedIdentityStatus) rowEl.classList.add('has-unresolved-identity');
                    // Encabezado de la tarjeta: avatar · nombre y ficha · horas y estado.
                    const rowHead = element('div', null, { className: 'mini-row-head' });
                    const rowIdentity = element('div', null, { className: 'mini-row-identity' });
                    const rowMeta = element('div', null, { className: 'mini-row-meta' });
                    const rowTrail = element('div', null, { className: 'mini-row-trail' });
                    rowIdentity.append(
                        element('span', item.displayName || 'Sin nombre', { className: 'mini-row-name' }),
                        rowMeta
                    );
                    rowMeta.append(element('span', item.displayNumber ? `#${item.displayNumber}` : '', { className: 'mini-row-number' }));
                    rowTrail.append(element('span', item.normalHours !== null
                        ? this.formatConnectedHours(item.normalHours, item.overtimeHours, { status: item.sourceStatus, rosterStatus: item.rosterStatus })
                        : 'Por decidir', { className: `mini-row-hours${item.normalHours === null ? ' is-pending' : ''}` }));
                    // En la comparación con SA, «resuelto entre Minis» no basta: si
                    // falta elegir entre Mini y el valor actual, se dice así.
                    const awaitingSaDecision = isSaStage && item.status === 'resolved' &&
                        this.isConsolidationRowPending(item, dayState, isMiniStage);
                    if (awaitingSaDecision) rowEl.classList.add('is-awaiting-sa');
                    if (!hideRepeatedIdentityStatus) {
                        rowTrail.append(item.status === 'resolved' && !awaitingSaDecision
                            ? resolvedCheckSvg('Resuelto')
                            : element('span', awaitingSaDecision ? 'Cambio por revisar' : statusLabel, {
                                className: `mini-row-status is-${awaitingSaDecision ? 'conflict' : item.status}`
                            }));
                    }
                    rowHead.append(
                        element('span', personInitials(item.displayName), { className: 'mini-row-avatar', 'aria-hidden': 'true' }),
                        rowIdentity
                    );
                    if (textActions) rowEl.classList.add('is-text-comparison');
                    else rowHead.append(rowTrail);
                    rowEl.append(rowHead);
                    if (singleMiniReview && this.isConsolidationRowPending(item, dayState, isMiniStage)) {
                        const pendingIndex = __partition.pending.findIndex(candidate => candidate.id === item.id);
                        if (pendingIndex >= 0 && __partition.pending.length > 0) {
                            rowTrail.append(element('span', `${pendingIndex + 1}/${__partition.pending.length}`, {
                                className: 'mini-row-review-index',
                                'aria-label': `Incidencia ${pendingIndex + 1} de ${__partition.pending.length}`
                            }));
                        }
                    }
                    if (sourcesText) {
                        const sourceLabel = textActions && sourcesText === 'Mini' ? sourcesText : `Mini: ${sourcesText}`;
                        rowMeta.append(element('span', sourceLabel, { className: 'mini-row-provenance', dataset: { miniSourceProvenance: '' } }));
                    }
                    const itemTechnical = technicalDetailsDisclosure(consolidationTechnicalLines(item));
                    if (itemTechnical) (secondaryActions || rowMeta).append(itemTechnical);

                    // Multi-day Resolver interactive controls
                    if (this.multiDayResolver) {
                        // 1. Unresolved Identity
                        if (!this.textComparison && (item.status === 'identity_conflict' || !item.saEmployeeId)) {
                            rowEl.append(this.buildConnectedIdentityControls(item));
                        }

                        // 2. Hours conflict between Minis. Keep the chosen source visible
                        // until the day is confirmed so the decision remains inspectable/changeable.
                        const hadSourceChoice = Array.isArray(item.sources) && item.sources.length > 1 &&
                            (item.status === 'conflict' || item.resolutionSource || Array.isArray(item.conflictingHours));
                        if (isMiniStage && hadSourceChoice) {
                            const resolveHoursEl = element('div', null, {
                                className: 'mini-hours-resolve-row',
                                dataset: { miniHoursConflict: item.id }
                            });
                            resolveHoursEl.append(element('span', item.resolutionSource
                                ? 'Versión elegida'
                                : '¿Qué Mini tiene la asistencia correcta?', { className: 'mini-control-label' }));
                            item.sources.forEach((src, srcIndex) => {
                                if (src.missingRoster === true) return;
                                const sourceName = humanSourceLabel(src);
                                const sourceDetail = this.formatConnectedHours(src.normalHours, src.overtimeHours, {
                                    status: src.status,
                                    rosterStatus: src.rosterStatus,
                                    missingRoster: false
                                });
                                const selected = Boolean(item.resolutionSource?.deviceId && item.resolutionSource.deviceId === src.deviceId);
                                const srcBtn = actionButton('', 'resolve-hours');
                                srcBtn.classList.add('mini-source-choice');
                                srcBtn.setAttribute('aria-label', `${sourceName}: ${sourceDetail}`);
                                srcBtn.append(
                                    element('span', sourceName, { className: 'mini-source-choice-name' }),
                                    element('span', ': ', { className: 'mini-summary-sep' }),
                                    element('span', sourceDetail, { className: 'mini-source-choice-value' })
                                );
                                srcBtn.dataset.miniItemId = item.id;
                                srcBtn.dataset.miniSourceIndex = String(srcIndex);
                                srcBtn.classList.toggle('is-selected', selected);
                                srcBtn.setAttribute('aria-pressed', selected ? 'true' : 'false');
                                if (selected) srcBtn.append(selectedCheckSvg());
                                srcBtn.addEventListener('click', async () => {
                                    this.multiDayResolver.resolveItemHours(item.id, { sourceIndex: srcIndex });
                                    await this.persistMiniProgress();
                                    this.render();
                                });
                                resolveHoursEl.append(srcBtn);
                            });
                            rowEl.append(resolveHoursEl);
                        }

                        // 3. Existing SA conflict
                        if (textActions) {
                            const detail = actionButton(item.confirmed ? 'Modificar selección' : item.needsDetailedReview ? 'Resolver en detalle' : 'Revisar en detalle', 'review-text-detail', dayState?.status === 'applied');
                            detail.classList.add('mini-import-action-secondary');
                            detail.addEventListener('click', () => this.openIndividualReview([item.textReviewKey]));
                            rowEl.append(this.renderTextComparisonHours(item, rowTrail));
                            textActions.append(detail);
                        }

                        if (dayState && dayState.conflictPlan && !item.needsDetailedReview) {
                            const conflictRow = dayState.conflictPlan.rows.find(r => r.employeeId === item.saEmployeeId);
                            if (conflictRow && !conflictRow.isIdentical && (!this.textComparison || conflictRow.existing)) {
                                const saConflictEl = element('div', null, {
                                    className: 'mini-sa-conflict-row',
                                    dataset: { miniSaConflict: item.saEmployeeId }
                                });
                                const existingRecord = conflictRow.existing?.record || null;
                                const existingNormal = existingRecord?.hoursWorked || 0;
                                const existingOvertime = existingRecord?.overtimeHours || 0;
                                const importedTotal = Number(item.normalHours || 0) + Number(item.overtimeHours || 0);
                                const existingTotal = existingNormal + existingOvertime;
                                const selectedAction = conflictRow.decision?.action || 'keep_existing';
                                const importedSelected = selectedAction === 'use_imported';
                                const currentSelected = !importedSelected;

                                const compare = element('div', null, {
                                    className: 'mini-sa-compare',
                                    dataset: { miniSaCompare: item.saEmployeeId }
                                });
                                const importedSide = element('div', null, {
                                    className: `mini-sa-compare-side ${importedSelected ? 'is-selected' : 'is-discarded'}`
                                });
                                importedSide.append(
                                    element('span', 'Mini', { className: 'mini-sa-compare-label' }),
                                    element('strong', this.formatConnectedHours(item.normalHours, item.overtimeHours, {
                                        status: item.sourceStatus,
                                        rosterStatus: item.rosterStatus
                                    }), { className: 'mini-sa-compare-value' })
                                );
                                const currentStatus = existingRecord?.present === false && existingTotal === 0 ? 'unmarked' : 'present';
                                const currentSide = element('div', null, {
                                    className: `mini-sa-compare-side ${currentSelected ? 'is-selected' : 'is-discarded'}`
                                });
                                currentSide.append(
                                    element('span', 'Actual', { className: 'mini-sa-compare-label' }),
                                    element('strong', this.formatConnectedHours(existingNormal, existingOvertime, {
                                        status: currentStatus
                                    }), { className: 'mini-sa-compare-value' })
                                );
                                compare.append(importedSide, comparisonArrowSvg(), currentSide);

                                const actions = element('div', null, { className: 'mini-sa-conflict-actions' });
                                const useImportedBtn = actionButton('Usar Mini', 'use-imported');
                                useImportedBtn.classList.add('mini-sa-choice-button');
                                useImportedBtn.classList.toggle('is-selected', importedSelected);
                                useImportedBtn.setAttribute('aria-pressed', importedSelected ? 'true' : 'false');
                                useImportedBtn.dataset.miniEmployeeId = item.saEmployeeId;
                                useImportedBtn.dataset.miniDate = group.workDate;
                                useImportedBtn.addEventListener('click', () => {
                                    this.multiDayResolver.resolveDayConflict(group.workDate, item.saEmployeeId, { action: 'use_imported' });
                                    this.render();
                                });

                                const keepCurrentBtn = actionButton('Conservar actual', 'keep-sa');
                                keepCurrentBtn.classList.add('mini-sa-choice-button');
                                keepCurrentBtn.classList.toggle('is-selected', currentSelected);
                                keepCurrentBtn.setAttribute('aria-pressed', currentSelected ? 'true' : 'false');
                                keepCurrentBtn.dataset.miniEmployeeId = item.saEmployeeId;
                                keepCurrentBtn.dataset.miniDate = group.workDate;
                                keepCurrentBtn.addEventListener('click', () => {
                                    this.multiDayResolver.resolveDayConflict(group.workDate, item.saEmployeeId, { action: 'keep_existing' });
                                    this.render();
                                });
                                actions.append(useImportedBtn, keepCurrentBtn);
                                saConflictEl.append(compare, actions);
                                rowEl.append(saConflictEl);
                            }

                            const importedTotal = Number(conflictRow?.imported?.normalHours || 0) +
                                Number(conflictRow?.imported?.overtimeHours || 0);
                            const positionIds = Array.isArray(conflictRow?.employeePositionIds)
                                ? conflictRow.employeePositionIds
                                : [];
                            const showPositionChoices = conflictRow &&
                                conflictRow.decision?.action === 'use_imported' &&
                                importedTotal > 0 &&
                                positionIds.length > 1;
                            if (showPositionChoices) {
                                const positionEl = element('div', null, {
                                    className: 'mini-position-resolve-row is-button-grid',
                                    dataset: { miniPositionConflict: item.saEmployeeId }
                                });
                                positionEl.append(element('span', 'Seleccionar posición', {
                                    className: 'mini-control-label'
                                }));
                                const choices = element('div', null, {
                                    className: 'mini-position-choice-row',
                                    role: 'group',
                                    'aria-label': 'Seleccionar posición para las horas importadas'
                                });
                                positionIds.forEach(positionId => {
                                    const position = this.positions.find(pos => pos.id === positionId);
                                    const selected = conflictRow.targetPositionId === positionId ||
                                        conflictRow.positionAllocations?.some(allocation => allocation.positionId === positionId);
                                    const positionBtn = actionButton(position?.name || positionId, 'resolve-position');
                                    positionBtn.classList.add('mini-position-choice-button');
                                    positionBtn.classList.toggle('is-selected', selected);
                                    positionBtn.setAttribute('aria-pressed', selected ? 'true' : 'false');
                                    positionBtn.dataset.miniEmployeeId = item.saEmployeeId;
                                    positionBtn.dataset.miniDate = group.workDate;
                                    positionBtn.dataset.miniPositionId = positionId;
                                    positionBtn.addEventListener('click', () => {
                                        this.multiDayResolver.resolveDayConflict(group.workDate, item.saEmployeeId, {
                                            action: 'use_imported',
                                            targetPositionId: positionId
                                        });
                                        this.render();
                                    });
                                    choices.append(positionBtn);
                                });
                                positionEl.append(choices);
                                rowEl.append(positionEl);
                            }
                        }
                    }

                    if ((isMiniStage || isSaStage) &&
                        dayState?.status !== 'applied' &&
                        dayState?.status !== 'mini_day_completed' &&
                        this.multiDayResolver &&
                        !(item.status === 'identity_conflict' || !item.saEmployeeId)) {
                        const ignoreActions = element('div', null, {
                            dataset: { miniIgnoreAttendance: item.id },
                            className: textActions ? 'mini-text-row-ignore' : 'mini-import-unit-actions'
                        });
                        const ignoreBtn = actionButton(textActions ? 'Ignorar asistencia' : 'Ignorar esta asistencia', 'ignore-consolidated-attendance');
                        ignoreBtn.classList.add('mini-import-action-secondary');
                        ignoreBtn.dataset.miniItemId = item.id;
                        ignoreBtn.dataset.miniDate = group.workDate;
                        ignoreBtn.addEventListener('click', () => this.requestIgnoreConsolidatedItem(item));
                        ignoreActions.append(ignoreBtn);
                        (secondaryActions || rowEl).append(ignoreActions);
                    }

                    if (textActions) {
                        if (secondaryActions.childElementCount) textActions.append(secondaryActions);
                        rowEl.append(textActions);
                    }
                    itemsList.append(rowEl);
                });
                groupEl.append(itemsList);
                if (__showResolvedToggle) {
                    groupEl.append(this.buildResolvedToggle(group, __partition.resolved.length, __resolvedExpanded));
                }
                groupsContainer.append(groupEl);
            });
        } else {
            // mode === 'period'
            const periodHeader = element('h4', `Período: ${grouped.periodStart} al ${grouped.periodEnd}`);
            groupsContainer.append(periodHeader);

            const itemsList = element('div', null, { className: 'mini-consolidation-items-list' });
            grouped.employeeGroups.forEach(emp => {
                const rowEl = element('div', null, {
                    className: `mini-consolidation-row is-${emp.hasConflicts ? 'conflict' : 'resolved'}`,
                    dataset: { miniConsolidationItem: `period:${emp.saEmployeeId}` }
                });
                rowEl.append(
                    element('span', emp.displayName, { className: 'mini-row-name' }),
                    element('span', `#${emp.displayNumber}`, { className: 'mini-row-number' }),
                    element('span', `${emp.totalNormalHours}h norm / ${emp.totalOvertimeHours}h extra`, { className: 'mini-row-hours' }),
                    emp.hasConflicts
                        ? element('span', 'Conflicto', { className: 'mini-row-status is-conflict' })
                        : resolvedCheckSvg('Resuelto')
                );
                itemsList.append(rowEl);
            });
            if (grouped.unresolvedItems.length > 0) {
                const unresHeader = element('h5', `Identidades no resueltas (${grouped.unresolvedItems.length})`);
                groupsContainer.append(unresHeader);
                grouped.unresolvedItems.forEach(item => {
                    const rowEl = element('div', null, {
                        className: 'mini-consolidation-row is-identity_conflict',
                        dataset: { miniConsolidationItem: item.id }
                    });
                    const periodSources = Array.isArray(item.sources)
                        ? [...new Set(item.sources.map(humanSourceLabel).filter(Boolean))].join(', ')
                        : '';
                    rowEl.append(
                        element('span', item.displayName || 'Sin nombre', { className: 'mini-row-name' }),
                        element('span', item.displayNumber ? `#${item.displayNumber}` : '', { className: 'mini-row-number' }),
                        element('span', `${item.normalHours}h`, { className: 'mini-row-hours' }),
                        element('span', 'Identidad no resuelta', { className: 'mini-row-status is-identity_conflict' })
                    );
                    if (periodSources) {
                        rowEl.append(element('span', `Mini: ${periodSources}`, { className: 'mini-row-provenance', dataset: { miniSourceProvenance: '' } }));
                    }
                    const periodTechnical = technicalDetailsDisclosure(consolidationTechnicalLines(item));
                    if (periodTechnical) rowEl.append(periodTechnical);

                    if (this.multiDayResolver) {
                        rowEl.append(this.buildConnectedIdentityControls(item));
                    }

                    itemsList.append(rowEl);
                });
            }
            groupsContainer.append(itemsList);
        }

        // Single compact stage notice: one sentence, no counts (counts live only in the executive badges above).
        const proposalNotice = element('div', null, {
            className: 'mini-proposal-seam-notice',
            dataset: { miniProposalSeam: '' }
        });
        proposalNotice.append(
            element('strong', isMiniStage
                ? (singleMiniReview ? 'Revisar asistencia:' : 'Consolidar Minis:')
                : 'Comparar con SA:'),
            element('p', isMiniStage
                ? (singleMiniReview
                    ? 'Hay una sola fuente Mini. Aquí se revisan identidades o incidencias; SA no participa todavía y nada se aplica.'
                    : 'En este paso solo se consolidan los Minis. SA no participa todavía y nada se aplica.')
                : this.textComparison
                    ? 'Compara el texto con SA. Nada se aplica sin confirmación.'
                    : 'Esta etapa usa únicamente el consolidado Mini revisado para compararlo con SA. Nada se aplica sin confirmación.')
        );

        container.append(badges, groupsContainer);
        if (!isMiniStage && this.multiDayResolver && !this.textComparison) {
            const overtimeOption = element('label', null, {
                className: 'mini-import-overtime-option',
                dataset: { miniMergeOvertimeOption: '' }
            });
            const overtimeCheckbox = element('input', null, {
                type: 'checkbox',
                checked: this.mergeOvertimeIntoNormal,
                dataset: { miniMergeOvertime: '' }
            });
            const overtimeCopy = element('span', null, { className: 'mini-import-overtime-option-copy' });
            overtimeCopy.append(
                element('strong', 'Sumar horas extra a las horas normales al aplicar'),
                element('span', 'Activo por defecto. Ejemplo: 8 normales + 3 extra se guardan en SA como 11 horas normales.')
            );
            overtimeCheckbox.addEventListener('change', () => {
                this.mergeOvertimeIntoNormal = overtimeCheckbox.checked;
                this.multiDayResolver.setMergeOvertimeIntoNormal(this.mergeOvertimeIntoNormal);
                this.render();
            });
            overtimeOption.append(overtimeCheckbox, overtimeCopy);
            container.append(overtimeOption);
        }
        if (!(isMiniStage && singleMiniReview)) {
            container.append(proposalNotice);
        }

        // Footer de etapa: Mini↔Mini nunca aplica en SA. Sólo completa días y
        // produce un draft revisado; la aplicación existe únicamente en etapa SA.
        if (this.multiDayResolver) {
            const multiSummary = this.multiDayResolver.getMultiDaySummary();
            const batchSection = element('div', null, {
                className: `mini-consolidation-batch-actions${singleMiniReview ? ' is-single-mini-review' : ''}`,
                dataset: { miniBatchActions: '' }
            });
            const dates = this.multiDayResolver.workDates || [];
            const currentDate = dates[this.consolidationDayIndex] || null;
            const currentState = currentDate ? this.multiDayResolver.getDayState(currentDate) : null;
            const navWrap = element('div', null, {
                className: 'mini-consolidation-footer-nav',
                dataset: { miniFooterNav: '' }
            });
            navWrap.setAttribute('role', 'group');
            navWrap.setAttribute('aria-label', 'Navegación de la revisión');
            const pager = element('div', null, { className: 'mini-consolidation-day-pager' });
            const backInbox = actionButton('← Volver', 'back-connected-inbox');
            backInbox.classList.add('mini-import-action-secondary', 'mini-footer-back');
            backInbox.addEventListener('click', () => {
                if (this.textComparison) this.leaveTextComparison();
                else void this.openConnectedInbox();
            });
            pager.append(backInbox);
            if (dates.length > 1 && this.consolidationDayIndex > 0) {
                const prev = actionButton('Anterior', 'previous-consolidation-day');
                prev.classList.add('mini-import-action-secondary');
                prev.addEventListener('click', () => {
                    this.consolidationDayIndex = Math.max(0, this.consolidationDayIndex - 1);
                    this.render();
                });
                pager.append(prev);
            }
            if (dates.length > 1 && this.consolidationDayIndex < dates.length - 1) {
                const next = actionButton('Siguiente', 'next-consolidation-day');
                next.classList.add('mini-import-action-secondary');
                next.addEventListener('click', () => {
                    this.consolidationDayIndex = Math.min(dates.length - 1, this.consolidationDayIndex + 1);
                    this.render();
                });
                pager.append(next);
            }
            navWrap.append(pager);
            batchSection.append(navWrap);

            if (isMiniStage) {
                const reviewActions = element('div', null, { className: 'mini-day-review-actions' });
                if (currentState?.status === 'mini_day_ready') {
                    const leavePendingBtn = actionButton('Pendiente', 'leave-mini-day-pending');
                    leavePendingBtn.title = 'Guardar el progreso y continuar sin completar este día';
                    leavePendingBtn.setAttribute('aria-label', 'Dejar este día pendiente y continuar');
                    leavePendingBtn.classList.add('mini-import-action-secondary');
                    leavePendingBtn.addEventListener('click', () => { void this.leaveMiniDayPendingAndContinue(); });
                    const confirmDayBtn = actionButton('Confirmar día', 'complete-mini-day');
                    confirmDayBtn.title = 'Marcar este día como completamente revisado';
                    confirmDayBtn.classList.add('mini-import-action-primary');
                    confirmDayBtn.dataset.miniDate = currentDate || '';
                    confirmDayBtn.addEventListener('click', () => {
                        if (currentDate) void this.completeMiniDay(currentDate);
                    });
                    reviewActions.append(leavePendingBtn, confirmDayBtn);
                } else if (currentState?.status === 'stage_a_blocked') {
                    const leavePendingBtn = actionButton('Pendiente', 'leave-mini-day-pending');
                    leavePendingBtn.title = 'Guardar el progreso y continuar sin completar este día';
                    leavePendingBtn.setAttribute('aria-label', 'Dejar este día pendiente y continuar');
                    leavePendingBtn.classList.add('mini-import-action-secondary');
                    leavePendingBtn.addEventListener('click', () => { void this.leaveMiniDayPendingAndContinue(); });
                    reviewActions.append(leavePendingBtn);
                }
                if (reviewActions.childElementCount > 0) {
                    const decisionWrap = element('div', null, {
                        className: 'mini-consolidation-footer-decision',
                        dataset: { miniFooterDecision: '' }
                    });
                    decisionWrap.setAttribute('role', 'group');
                    decisionWrap.setAttribute('aria-label', 'Decisión del día actual');
                    decisionWrap.append(reviewActions);
                    batchSection.append(decisionWrap);
                }

                const flowActions = element('div', null, {
                    className: 'mini-consolidation-flow-actions is-global'
                });
                const discardBtn = actionButton('Descartar', 'discard-active-consolidation');
                discardBtn.classList.add('mini-import-action-danger');
                discardBtn.setAttribute('aria-label', 'Descartar consolidación actual');
                discardBtn.addEventListener('click', () => { void this.discardActiveConsolidation(); });
                flowActions.append(discardBtn);
                if (this.multiDayResolver.isMiniStageComplete()) {
                    const createBtn = actionButton('Crear consolidado', 'create-mini-consolidated');
                    createBtn.classList.add('mini-import-action-primary');
                    createBtn.addEventListener('click', () => { void this.createMiniConsolidatedDraft(); });
                    flowActions.append(createBtn);
                }
                const globalWrap = element('div', null, {
                    className: 'mini-consolidation-footer-global',
                    dataset: { miniFooterGlobal: '' }
                });
                globalWrap.setAttribute('role', 'group');
                globalWrap.setAttribute('aria-label', 'Acciones globales');
                globalWrap.append(flowActions);
                batchSection.append(globalWrap);
                if (!this.multiDayResolver.isMiniStageComplete()) {
                    batchSection.append(element('span', 'Resuelve las incidencias del día o déjalo pendiente para continuar.', {
                        className: 'mini-import-complete-hint'
                    }));
                }
            } else {
                const applyReadyBtn = actionButton(
                    'Aplicar listos',
                    'apply-ready-days',
                    multiSummary.readyDaysCount === 0
                );
                applyReadyBtn.title = `${multiSummary.readyDaysCount} día(s) listos para aplicar`;
                applyReadyBtn.classList.add('mini-import-action-primary');
                applyReadyBtn.addEventListener('click', async () => {
                    try {
                        const readyDates = this.multiDayResolver.workDates
                            .filter(date => this.multiDayResolver.getDayState(date)?.status === 'ready');
                        const gate = this.textComparison ? true : this.guardMiniImportDates(readyDates);
                        if (gate !== true && !(await gate)) return;
                        await this.multiDayResolver.applyReadyDays();
                        this.render();
                    } catch (err) {
                        console.error('Error applying ready days:', err);
                        window.showNotification?.(
                            'No se pudieron aplicar los días listos. La asistencia no fue modificada.',
                            'error'
                        );
                    }
                });
                const allDaysApplied = multiSummary.totalDays > 0 && multiSummary.appliedDaysCount === multiSummary.totalDays;
                const completeBtn = actionButton(
                    'Finalizar',
                    'complete-connected-import',
                    !allDaysApplied || (!this.textComparison && this.selectedDraftIds.size === 0)
                );
                completeBtn.title = 'Finalizar la importación cuando todos los días estén aplicados';
                completeBtn.classList.add('mini-import-action-primary');
                completeBtn.addEventListener('click', () => { void this.completeConnectedImport(); });
                const flowActions = element('div', null, { className: 'mini-consolidation-flow-actions' });
                if (!this.textComparison) flowActions.append(applyReadyBtn);
                flowActions.append(completeBtn);
                const globalWrap = element('div', null, {
                    className: 'mini-consolidation-footer-global',
                    dataset: { miniFooterGlobal: '' }
                });
                globalWrap.setAttribute('role', 'group');
                globalWrap.setAttribute('aria-label', 'Acciones globales');
                globalWrap.append(flowActions);
                batchSection.append(globalWrap);
                if (!allDaysApplied) {
                    batchSection.append(element('span', this.textComparison
                        ? 'Revisa y aplica el reporte para finalizar.'
                        : 'Compara y aplica todos los días para completar la importación.', {
                        className: 'mini-import-complete-hint'
                    }));
                }
            }
            container.append(batchSection);
        }

        if (this.textComparison) {
            const status = this.renderApplyStatus();
            if (status) container.insertBefore(status, container.querySelector('[data-mini-batch-actions]'));
            if (['pending', 'success'].includes(this.applyStatus)) {
                container.querySelectorAll('button, input, select').forEach(control => {
                    if (control.dataset.miniAction !== 'complete-connected-import') control.disabled = true;
                });
            }
        }

        return container;
    }

    renderSetup() {
        const section = element('div', null, { className: 'mini-import-setup' });
        section.append(renderTopbar(2, 4, 'Importar asistencia desde Mini', 'Paso 2 · Validación', 'VALIDACIÓN', () => this.close()));
        const content = element('div', null, { className: 'mini-import-content-gutter' });

        const introCard = element('div', null, { className: 'mini-import-intro-card' });
        introCard.append(
            element('h2', 'Comprueba la fecha y jornada'),
            element('p', 'Verifica los datos generales detectados antes de conciliar.')
        );
        const summary = element('dl', null, {
            className: 'mini-import-setup-summary',
            dataset: { miniSetupSummary: '' }
        });
        const summaries = [
            ['Fecha', this.draft.confirmedDate
                ? displayDate(this.draft.confirmedDate) : 'Fecha pendiente', 'miniSummaryDate'],
            ['Distribución', modeLabel(this.draft.allocationMode), 'miniSummaryMode'],
            ['Personas', `${this.parsed.rows.length} detectadas`, 'miniRowCount']
        ];
        summaries.forEach(([term, value, key]) => {
            summary.append(element('div', null, { className: 'mini-import-summary-item' }));
            summary.lastElementChild.append(
                element('dt', term),
                element('dd', value, { dataset: { [key]: '' } })
            );
        });
        introCard.append(summary);

        const footer = element('div', null, { className: 'mini-import-footer' });
        const back = actionButton('Volver al texto', 'back');
        back.classList.add('mini-import-action-secondary');
        back.addEventListener('click', () => {
            this.stage = 'paste';
            this.render();
        });
        const continueButton = actionButton('Continuar a revisión', 'continue', !this.canContinue());
        continueButton.classList.add('mini-import-action-primary');
        continueButton.addEventListener('click', () => this.startReview());
        footer.append(back, continueButton);

        content.append(
            introCard,
            this.renderDateSetup(),
            this.renderAllocationSetup(),
            this.renderSourceSummary(),
            this.renderRows(),
            element('p', this.canContinue()
                ? 'La preparación está completa. Haz clic para avanzar a la conciliación.'
                : 'Confirma la fecha y corrige las advertencias antes de continuar.', {
                className: 'mini-import-help',
                dataset: { miniContinueHelp: '' }
            })
        );
        section.append(content, footer);
        return section;
    }

    renderSourceSummary() {
        const section = element('section', null, { className: 'mini-import-source-summary' });
        const details = element('details', null, {
            className: 'mini-import-source-details',
            dataset: { miniSourceDetails: '' }
        });
        details.append(
            element('summary', 'Ver reporte original'),
            element('pre', this.source, { dataset: { miniSourcePreview: '' } })
        );
        section.append(details);
        if (this.parsed.unparsedFragments.length) {
            const unparsed = element('div', null, {
                className: 'mini-import-warning',
                dataset: { miniUnparsed: '' },
                role: 'alert'
            });
            unparsed.append(element('strong', 'Texto no interpretado:'));
            const list = element('ul');
            this.parsed.unparsedFragments.forEach(fragment => {
                list.append(element('li', fragment.text));
            });
            unparsed.append(list);
            section.append(unparsed);
        }
        const invalidRows = this.draft.rows.filter(row => row.sourceRow.errors.length);
        if (invalidRows.length) {
            section.append(element(
                'div',
                `${invalidRows.length} fila(s) tienen horas que requieren corrección.`,
                { className: 'mini-import-warning', role: 'alert' }
            ));
        }
        return section;
    }

    renderDateSetup() {
        const isCollapsed = Boolean(this.dateCardCollapsed && this.draft?.confirmedDate && this.draft.dateBlockers.length === 0);
        const card = element('div', null, {
            className: `mini-import-substep-card ${isCollapsed ? 'is-collapsed' : 'is-active'}`,
            dataset: { miniDateCard: '' }
        });

        const header = element('div', null, { className: 'mini-import-substep-header' });
        header.addEventListener('click', () => {
            this.dateCardCollapsed = !this.dateCardCollapsed;
            card.classList.toggle('is-collapsed', this.dateCardCollapsed);
            card.classList.toggle('is-active', !this.dateCardCollapsed);
        });

        const titleWrap = element('div', null, { className: 'mini-import-substep-title-wrap' });
        titleWrap.append(element('span', '1. Confirmar fecha', { className: 'mini-import-substep-title' }));
        if (this.draft?.confirmedDate) {
            const dateBadge = element('span', null, {
                className: 'mini-import-substep-badge is-confirmed'
            });
            dateBadge.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px"><polyline points="20 6 9 17 4 12"/></svg>${displayDate(this.draft.confirmedDate)}`;
            titleWrap.append(dateBadge);
        }
        header.append(titleWrap, chevronSvg());
        card.append(header);

        const body = element('div', null, { className: 'mini-import-substep-body' });
        const hint = this.parsed.header.dateHint;
        body.append(element('p', hint
            ? `${hint.weekday}, ${hint.day}/${hint.month} · ${hint.year ?? 'año no incluido'}`
            : 'El reporte no incluye una fecha reconocible.', {
            className: 'mini-import-date-hint-text',
            dataset: { miniDateHint: '' }
        }));
        body.append(element(
            'p',
            'Compara la fecha completa con el encabezado de Mini. No se importará nada hasta confirmarla.',
            { className: 'mini-import-help', dataset: { miniDateHelp: '' } }
        ));
        const id = `mini-attendance-date-${this.controlId}`;
        const input = element('input', null, {
            id,
            type: 'date',
            value: this.pendingDate,
            dataset: { miniDate: '' }
        });
        input.addEventListener('input', () => { this.pendingDate = input.value; });
        const confirm = actionButton('Confirmar fecha', 'confirm-date');
        confirm.classList.add('mini-import-action-primary');
        confirm.addEventListener('click', () => this.confirmDate());
        const blockers = element('div', this.draft.dateBlockers.map(dateBlockerText).join(' '), {
            dataset: { miniDateBlockers: '' },
            role: 'status'
        });
        const dateRow = element('div', null, { className: 'mini-import-date-row' });
        dateRow.append(input, confirm);
        body.append(
            element('label', 'Fecha completa', {
                htmlFor: id,
                style: 'font-weight: 600; font-size: 13px; display: block; margin-bottom: 4px;'
            }),
            dateRow,
            blockers
        );

        const wrapper = element('div', null, { className: 'mini-import-substep-collapse-wrapper' });
        wrapper.append(body);
        card.append(wrapper);
        return card;
    }

    renderAllocationSetup() {
        const isCollapsed = Boolean(this.allocationCardCollapsed);
        const card = element('div', null, {
            className: `mini-import-substep-card ${isCollapsed ? 'is-collapsed' : 'is-active'}`
        });

        const header = element('div', null, { className: 'mini-import-substep-header' });
        header.addEventListener('click', () => {
            this.allocationCardCollapsed = !this.allocationCardCollapsed;
            card.classList.toggle('is-collapsed', this.allocationCardCollapsed);
            card.classList.toggle('is-active', !this.allocationCardCollapsed);
        });

        const titleWrap = element('div', null, { className: 'mini-import-substep-title-wrap' });
        titleWrap.append(element('span', '2. Distribuir horas', { className: 'mini-import-substep-title' }));
        titleWrap.append(element('span', modeLabel(this.draft.allocationMode), {
            className: 'mini-import-substep-badge',
            dataset: { miniCurrentMode: '' }
        }));
        header.append(titleWrap, chevronSvg());
        card.append(header);

        const body = element('div', null, { className: 'mini-import-substep-body' });
        body.append(element(
            'p',
            `Puedes mantener todo como normal o separar el excedente sobre el límite regular de ${this.regularLimit} horas.`,
            { className: 'mini-import-help', dataset: { miniAllocationHelp: '' } }
        ));
        const options = element('div', null, { className: 'mini-import-allocation-options' });
        for (const mode of ['all_normal', 'split_at_regular_limit']) {
            const id = `mini-mode-${mode}-${this.controlId}`;
            const optCard = element('label', null, {
                htmlFor: id,
                className: `mini-import-allocation-card ${this.draft.allocationMode === mode ? 'is-selected' : ''}`
            });
            const radio = element('input', null, {
                id,
                type: 'radio',
                name: `mini-allocation-${this.controlId}`,
                value: mode,
                checked: this.draft.allocationMode === mode
            });
            radio.addEventListener('change', () => {
                if (radio.checked) {
                    this.setAllocationMode(mode);
                }
            });
            const textWrap = element('div');
            textWrap.append(
                element('div', modeLabel(mode), { style: 'font-weight: 700; font-size: 13.5px; color: var(--mini-text);' }),
                element('div', mode === 'all_normal' ? 'Asigna todas las horas como jornada ordinaria' : `Separa las horas que pasen de ${this.regularLimit}h como extra`, { style: 'font-size: 11.5px; color: var(--mini-text-dim); margin-top: 3px;' })
            );
            optCard.append(radio, textWrap);
            options.append(optCard);
        }
        body.append(options);

        const wrapper = element('div', null, { className: 'mini-import-substep-collapse-wrapper' });
        wrapper.append(body);
        card.append(wrapper);
        return card;
    }

    renderRows() {
        const warningCount = this.draft.rows.filter(row => row.blockers.length > 0).length;
        const section = element('details', null, {
            className: 'mini-import-preview',
            dataset: { miniRowsDetails: '' }
        });
        const summary = element('summary', null);
        summary.append(
            element('strong', 'Vista previa de empleados'),
            element(
                'span',
                `${this.draft.rows.length} fila${this.draft.rows.length === 1 ? '' : 's'} · ` +
                `${warningCount} ${warningCount === 1 ? 'requiere' : 'requieren'} atención`
            )
        );
        section.append(
            summary,
            element('p', 'Estas coincidencias todavía pueden corregirse en la revisión.', {
                className: 'mini-import-help'
            })
        );
        const table = element('table', null, {
            className: 'mini-import-rows',
            dataset: { miniRowsTable: '' }
        });
        const labels = ['N.º Mini', 'Nombre', 'Total', 'Normales', 'Extra', 'Coincidencia SA'];
        const head = element('thead');
        const headingRow = element('tr');
        labels.forEach(label => headingRow.append(element('th', label, { scope: 'col' })));
        head.append(headingRow);
        const body = element('tbody');
        this.draft.rows.forEach(row => {
            const item = element('tr', null, {
                dataset: { miniRawRow: '', miniAllocationRow: '' }
            });
            const values = [
                row.sourceRow.rawNumber,
                row.sourceRow.rawName,
                `${row.sourceRow.totalHours} h`,
                `${row.allocation.normalHours} h`,
                `${row.allocation.overtimeHours} h`,
                matchLabel(row.match.status)
            ];
            values.forEach((value, index) => {
                item.append(element('td', value, { dataset: { label: labels[index] } }));
            });
            body.append(item);
        });
        table.append(head, body);
        section.append(table);
        return section;
    }

    updateDraftUnit(item, container, approved) {
        const employeeId = container.querySelector('[data-mini-employee]').value;
        const allocation = {
            normalHours: Number(container.querySelector('[data-mini-normal]').value),
            overtimeHours: Number(container.querySelector('[data-mini-overtime]').value)
        };
        item.sourceIndexes.forEach(sourceIndex => {
            this.draft = editMiniAttendanceDraftRow(this.draft, sourceIndex, allocation);
            this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, {
                ...(employeeId ? { employeeId } : {}),
                approved
            });
        });
        this.resetApplyState();
        this.rebuildConflictPlan();
        this.render();
    }

    acceptReviewUnit(item, container) {
        const employeeId = container.querySelector('[data-mini-employee]')?.value || '';
        const positionAllocations = this.readPositionAllocations(container);
        const rememberInput = container.querySelector('[data-mini-remember-match]');
        const remember = rememberInput?.checked === true && (!this.connectedReview?.consolidation.fromRevisionesExcel ||
            !rememberInput.closest('label')?.hidden);
        const selectedDecision = container
            .querySelector('[data-mini-attendance-source]:checked')?.value;
        const manualBase = container.dataset.miniManualAdjustment === 'true'
            ? (selectedDecision || 'use_imported') : null;
        const conflictingSourceHours = new Set(item.occurrences.map(occurrence =>
            occurrence.totalHours
        )).size > 1;
        const consolidatedAllocation = positionAllocations.reduce((summary, allocation) => ({
            normalHours: summary.normalHours + allocation.normalHours,
            overtimeHours: summary.overtimeHours + allocation.overtimeHours
        }), { normalHours: 0, overtimeHours: 0 });

        item.sourceIndexes.forEach(sourceIndex => {
            if (conflictingSourceHours && (manualBase || selectedDecision !== 'keep_existing') &&
                positionAllocations.length > 0) {
                this.draft = editMiniAttendanceDraftRow(
                    this.draft,
                    sourceIndex,
                    consolidatedAllocation
                );
            }
            this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, {
                ...(employeeId ? { employeeId } : {}),
                approved: true
            });
        });

        this.resetApplyState();
        this.rebuildConflictPlan();
        const rowIndex = this.conflictPlan.rows.findIndex(row =>
            row.sourceIndexes.some(index => item.sourceIndexes.includes(index))
        );
        if (rowIndex >= 0) {
            const row = this.conflictPlan.rows[rowIndex];
            const action = manualBase ? 'use_imported' : selectedDecision ||
                (row.existing ? 'keep_existing' : 'use_imported');
            this.conflictPlan = reviewMiniAttendanceConflict(this.conflictPlan, rowIndex, {
                action,
                acknowledged: true,
                positionAllocations,
                manualBase,
                collapseAcknowledged: action === 'use_imported' &&
                    (row.existing?.breakdown.length || 0) > 1
            });
        }

        if (container.dataset.miniSummaryQuickEdit !== 'true') {
            if (employeeId && this.connectedReview?.consolidation.fromRevisionesExcel) {
                this.rememberRevisionesIdentity(item, employeeId, remember);
            } else if (remember && employeeId) {
                const saving = this.rememberSelectedMatch(item, employeeId);
                this.textAliasSave = saving;
                saving.then(() => { if (this.textAliasSave === saving) this.textAliasSave = null; });
            }
        }
        if (this.automaticReviewKeys.includes(this.reviewItemKey(item))) {
            this.automaticReviewChoices.set(this.reviewItemKey(item), 'accept');
        }
        if (container.dataset.miniSummaryQuickEdit === 'true') {
            this.finishSummaryQuickEdit(this.reviewItemKey(item), true);
            return;
        }
        if (this.finishRevisionesDayReview()) return;
        if (this.individualReviewMode === 'single') {
            this.showAutomaticReview();
            return;
        }
        this.advanceReviewPageAfter(item.sourceIndexes);
        this.render();
        this.resetReviewViewport();
    }

    async rememberSelectedMatch(item, employeeId) {
        if (this.isCrossProjectRevisiones() || !this.aliasStore || !this.aliasScope) return;
        const employee = this.employees.find(candidate => candidate.id === employeeId);
        if (!isMiniAttendanceEmployeeEligible(employee)) return;
        try {
            await Promise.all(item.occurrences.map(occurrence => this.aliasStore.record({
                scope: this.aliasScope,
                rawNumber: occurrence.number,
                rawName: occurrence.name,
                targetEmployeeId: employeeId,
                targetNumberSnapshot: employee.number ?? null,
                targetNameSnapshot: employee.name ?? null
            }, { allowReplace: true, actorUid: this.actorUid })));
            this.aliases = await this.aliasStore.list(this.aliasScope);
            window.showNotification?.(
                `Coincidencia recordada para ${item.occurrences[0]?.number} · ` +
                `${item.occurrences[0]?.name}.`,
                'success'
            );
        } catch (error) {
            window.showNotification?.(
                `La asistencia fue revisada, pero no se pudo recordar la coincidencia: ` +
                `${error?.message || 'error desconocido'}`,
                'error'
            );
        }
    }

    ignoreReviewUnit(item, { pending = false } = {}) {
        const review = this.connectedReview;
        if (review?.consolidation.fromRevisionesExcel && !pending) {
            review.ignoredRows ??= new Map();
            for (const sourceIndex of item.sourceIndexes) {
                const source = this.draft.rows[sourceIndex]?.sourceRow;
                const date = this.connectedReviewDate();
                if (source) review.ignoredRows.set(date + ':' + sourceIndex, { date, label: 'N.º ' + source.rawNumber });
            }
        }
        item.sourceIndexes.forEach(sourceIndex => {
            this.draft = excludeMiniAttendanceDraftRow(this.draft, sourceIndex);
        });
        this.resetApplyState();
        this.rebuildConflictPlan();
        const occurrence = item.occurrences[0];
        window.showNotification?.(
            `${occurrence?.number} · ${occurrence?.name} ${pending ? 'quedó pendiente en este documento; SA no se modificó.' : 'fue excluido de esta importación.'}`,
            'info'
        );
        if (this.finishRevisionesDayReview()) return;
        if (this.individualReviewMode === 'single') {
            this.showAutomaticReview();
            return;
        }
        this.clampReviewPage();
        this.render();
        this.resetReviewViewport();
    }

    deferRevisionesUnit(item) {
        const review = this.connectedReview;
        if (!review?.consolidation.fromRevisionesExcel || ['pending', 'success'].includes(this.applyStatus) || this.confirmingImportDates) return;
        const date = this.connectedReviewDate();
        const current = this.buildReviewView().items.find(candidate => this.reviewItemKey(candidate) === this.reviewItemKey(item));
        if (!current || current.confirmed) return;
        review.deferredRows ??= new Map();
        for (const sourceIndex of current.sourceIndexes) {
            const source = this.draft.rows[sourceIndex]?.sourceRow;
            if (source) review.deferredRows.set(date + ':' + sourceIndex, { date, label: 'N.º ' + source.rawNumber });
        }
        this.ignoreReviewUnit(current, { pending: true });
    }

    requestIgnoreReviewUnit(item) {
        const occurrence = item.occurrences[0] || {};
        const message = `${occurrence.number} · ${occurrence.name} se excluirá únicamente ` +
            'de esta importación y no modificará la asistencia de SA. ¿Deseas continuar?';
        const review = this.connectedReview, date = this.connectedReviewDate();
        const proceed = () => {
            if (review?.consolidation.fromRevisionesExcel &&
                (this.connectedReview !== review || this.connectedReviewDate() !== date ||
                    ['pending', 'success'].includes(this.applyStatus))) return;
            this.ignoreReviewUnit(item);
        };
        if (typeof this.confirmIgnore === 'function') {
            Promise.resolve(this.confirmIgnore({ item, message })).then(confirmed => {
                if (confirmed) proceed();
            });
            return;
        }
        if (window.showConfirm) {
            window.showConfirm({
                title: review?.consolidation.fromRevisionesExcel ? 'Ignorar jornada' : 'Empleado no registrado',
                message,
                confirmText: 'Ignorar y continuar',
                cancelText: 'Volver',
                type: 'warning',
                onConfirm: proceed
            });
            return;
        }
        if (window.confirm?.(message)) proceed();
    }

    requestIgnoreConsolidatedItem(item) {
        if (!this.multiDayResolver || !item?.id) return;
        const label = [item.displayNumber ? `#${item.displayNumber}` : '', item.displayName || 'esta asistencia']
            .filter(Boolean).join(' · ');
        const message = `${label} se excluirá únicamente de esta importación y no modificará la asistencia de SA. ¿Deseas continuar?`;
        const proceed = async () => {
            this.multiDayResolver.excludeItem(item.id);
            this.resetApplyState();
            if (this.multiDayResolver.stage === 'mini') {
                await this.persistMiniProgress();
                window.showNotification?.(`${label} fue ignorada en esta importación.`, 'info');
                if (await this.advanceSingleMiniIfReady()) return;
            } else {
                window.showNotification?.(`${label} fue ignorada en esta importación.`, 'info');
            }
            this.render();
        };
        if (typeof this.confirmIgnore === 'function') {
            Promise.resolve(this.confirmIgnore({ item, message })).then(confirmed => {
                if (confirmed) void proceed();
            });
            return;
        }
        if (window.showConfirm) {
            window.showConfirm({
                title: 'Ignorar asistencia',
                message,
                confirmText: 'Ignorar y continuar',
                cancelText: 'Volver',
                type: 'warning',
                onConfirm: () => { void proceed(); }
            });
            return;
        }
        if (window.confirm?.(message)) void proceed();
    }

    async handleReactivateAndApply(item, container) {
        if (this.isCrossProjectRevisiones()) return;
        const empId = item.inactiveEmployee?.id || item.employee?.id;
        const empName = item.inactiveEmployee?.name || item.employee?.name || 'Empleado';
        const empNumber = item.inactiveEmployee?.number || item.employee?.number || '';
        const totalHours = item.allocation.normalHours + item.allocation.overtimeHours;

        const proceed = async () => {
            try {
                const reactivatedEmp = await this.reactivateEmployee(empId);
                const existingIdx = this.employees.findIndex(e => e.id === empId);
                if (existingIdx >= 0) {
                    this.employees[existingIdx] = { ...this.employees[existingIdx], ...reactivatedEmp, active: true };
                } else {
                    this.employees.push({ ...reactivatedEmp, active: true });
                }
                this.draft = reactivateMiniAttendanceDraftEmployee(this.draft, reactivatedEmp);
                item.sourceIndexes.forEach(sourceIndex => {
                    this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, {
                        employeeId: empId,
                        approved: true
                    });
                });
                this.resetApplyState();
                this.rebuildConflictPlan();

                const rowIndex = this.conflictPlan.rows.findIndex(row =>
                    row.sourceIndexes.some(index => item.sourceIndexes.includes(index))
                );
                if (rowIndex >= 0) {
                    const row = this.conflictPlan.rows[rowIndex];
                    const positionAllocations = row.positionAllocations.length
                        ? row.positionAllocations
                        : (row.employeePositionIds.length === 1 ? [{
                            positionId: row.employeePositionIds[0],
                            normalHours: item.allocation.normalHours,
                            overtimeHours: item.allocation.overtimeHours
                        }] : []);
                    this.conflictPlan = reviewMiniAttendanceConflict(this.conflictPlan, rowIndex, {
                        action: 'use_imported',
                        acknowledged: true,
                        positionAllocations
                    });
                }

                window.showNotification?.(
                    `Empleado ${empNumber ? `#${empNumber} ` : ''}${empName} reactivado en SA y asistencia lista para aplicar.`,
                    'success'
                );

                if (this.finishRevisionesDayReview()) return;
                if (this.individualReviewMode === 'single') {
                    this.showAutomaticReview();
                    return;
                }
                this.advanceReviewPageAfter(item.sourceIndexes);
                this.render();
                this.resetReviewViewport();
            } catch (err) {
                console.error('Error reactivando empleado:', err);
                window.showNotification?.(
                    `Error reactivando empleado: ${err?.message || 'error desconocido'}`,
                    'error'
                );
            }
        };

        const message = `¿Deseas reactivar a ${empNumber ? `#${empNumber} ` : ''}${empName} en SA y aplicar su asistencia de ${totalHours} h?`;
        if (typeof this.confirmReactivate === 'function') {
            const confirmed = await this.confirmReactivate({ item, message });
            if (confirmed) await proceed();
            return;
        }
        if (window.showConfirm) {
            window.showConfirm({
                title: 'Reactivar empleado en SA',
                message,
                confirmText: 'Sí, reactivar y aplicar',
                cancelText: 'Cancelar',
                type: 'info',
                onConfirm: proceed
            });
            return;
        }
        if (window.confirm?.(message)) {
            await proceed();
        }
    }

    updateConflictUnit(item, container, transition) {
        const rowIndex = this.conflictPlan.rows.findIndex(row =>
            row.sourceIndexes.some(index => item.sourceIndexes.includes(index))
        );
        if (rowIndex < 0) return;
        const targetPositionId = transition === 'select_position'
            ? container.querySelector('[data-mini-target-position]')?.value || undefined
            : undefined;
        this.conflictPlan = reviewMiniAttendanceConflict(this.conflictPlan, rowIndex, {
            action: container.querySelector('[data-mini-conflict-action]').value,
            acknowledged: true,
            targetPositionId,
            collapseAcknowledged: transition === 'confirm_collapse'
        });
        this.resetApplyState();
        this.render();
    }

    confirmReviewUnit(item, container) {
        if (!this.isReviewUnitComplete(item, container)) return;
        this.acceptReviewUnit(item, container);
    }

    acceptAutomaticMatches(container) {
        const view = this.buildReviewView();
        const automaticItems = this.automaticReviewItems(view);
        automaticItems.forEach(item => {
            const key = this.reviewItemKey(item);
            const choice = container.querySelector(
                `[data-mini-auto-choice="${key}"]:checked`
            )?.value || 'accept';
            this.automaticReviewChoices.set(key, choice);
            item.sourceIndexes.forEach(sourceIndex => {
                this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, {
                    approved: choice === 'accept'
                });
            });
        });
        this.resetApplyState();
        if (automaticItems.length) {
            this.rebuildConflictPlan();
            automaticItems
                .filter(item =>
                    (this.automaticReviewChoices.get(this.reviewItemKey(item)) || 'accept') ===
                    'accept'
                )
                .forEach(item => {
                    const rowIndex = this.conflictPlan.rows.findIndex(row =>
                        row.sourceIndexes.some(sourceIndex =>
                            item.sourceIndexes.includes(sourceIndex)
                        )
                    );
                    if (rowIndex < 0) return;
                    const row = this.conflictPlan.rows[rowIndex];
                    // An explicit individual adjustment already saved by the reviewer
                    // must survive the later bulk acceptance of the remaining rows.
                    if ((row.decision.manualBase || row.forcedWorksite) && row.decision.acknowledged) return;
                    const existingBreakdown = row.existing?.breakdown || [];
                    const positionAllocations = row.positionAllocations.length
                        ? row.positionAllocations
                        : existingBreakdown.map(allocation => ({
                            positionId: allocation.positionId,
                            normalHours: allocation.hours || 0,
                            overtimeHours: allocation.overtimeHours || 0
                        }));
                    this.conflictPlan = reviewMiniAttendanceConflict(
                        this.conflictPlan,
                        rowIndex,
                        {
                            action: 'use_imported',
                            acknowledged: true,
                            positionAllocations,
                            collapseAcknowledged: existingBreakdown.length > 1
                        }
                    );
                });
        }
        const nextView = this.buildReviewView();
        this.reviewStep = 'individual';
        this.individualReviewKeys = nextView.items
            .filter(item => !item.confirmed)
            .map(item => this.reviewItemKey(item));
        this.individualReviewMode = 'queue';
        this.reviewPageIndex = 0;
        this.individualReviewSingleWasConfirmed = false;
        if (!this.individualReviewKeys.length && !this.conflictPlan.hasBlockingIssues) {
            this.showFinalSummary({announceCompletion: !!this.connectedReview?.consolidation.fromRevisionesExcel});
            return;
        }
        this.render();
        this.resetReviewViewport();
    }

    acceptAllReadyMatches(container) {
        container.querySelectorAll('[data-mini-auto-choice][value="accept"]')
            .forEach(input => {
                input.checked = true;
                this.automaticReviewChoices.set(input.dataset.miniAutoChoice, 'accept');
            });
        this.acceptAutomaticMatches(container);
    }

    finishRevisionesDayReview() {
        // Editing an already-confirmed employee from the list should return to
        // that list. Only finishing a pending review automatically advances.
        if (!this.connectedReview?.consolidation.fromRevisionesExcel || this.reviewStep !== 'individual' ||
            (this.individualReviewMode === 'single' && this.individualReviewSingleWasConfirmed) ||
            !this.conflictPlan || this.conflictPlan.hasBlockingIssues ||
            this.buildReviewView().items.some(item => !item.confirmed)) return false;
        this.showFinalSummary({announceCompletion:true});
        return true;
    }

    clearDayReviewCompletion() {
        if (this.dayReviewCompletionTimer != null) clearTimeout(this.dayReviewCompletionTimer);
        this.dayReviewCompletionTimer = null;
        this.dayReviewCompletionElement?.remove();
        this.dayReviewCompletionElement = null;
    }

    showDayReviewCompletion() {
        if (!this.host || this.reviewStep !== 'summary') return;
        const view = this.buildReviewView();
        const excluded = this.draft.rows.filter(row => row.excluded).length;
        const overlay = element('div', null, {
            className: 'mini-import-day-completion-overlay',
            dataset: {miniDayReviewCompletion: ''}, role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true'
        });
        const card = element('div', null, {className:'mini-import-day-completion-card'});
        const icon = element('span', null, {className:'mini-import-day-completion-icon','aria-hidden':'true'});
        icon.append(resolvedCheckSvg());
        card.append(icon, element('strong', excluded ? 'Revisión del día lista' : '¡Revisión completa!'),
            element('span', `${displayDate(this.conflictPlan.date)} · ${view.summary.confirmed} ${view.summary.confirmed === 1 ? 'jornada confirmada' : 'jornadas confirmadas'}`),
            ...(excluded ? [element('small', `${excluded} ${excluded === 1 ? 'jornada quedó fuera' : 'jornadas quedaron fuera'} de esta importación.`)] : []),
            element('p', 'Pasando al resumen. Todavía no se han aplicado cambios.'));
        overlay.append(card);
        const shell = this.host.closest('.mini-attendance-review-shell') || this.host.querySelector('.mini-attendance-import');
        if (!shell) return;
        shell.append(overlay);
        this.dayReviewCompletionElement = overlay;
        this.dayReviewCompletionTimer = setTimeout(() => this.clearDayReviewCompletion(), 1400);
    }

    showFinalSummary({announceCompletion = false} = {}) {
        if (this.conflictPlan?.hasBlockingIssues) return;
        this.reviewStep = 'summary';
        this.reviewPageIndex = 0;
        this.render();
        this.resetReviewViewport();
        if (announceCompletion) {
            const heading = this.host?.querySelector('[data-mini-final-summary] h3');
            heading?.setAttribute('tabindex','-1');
            heading?.focus({preventScroll:true});
            this.showDayReviewCompletion();
        }
    }

    /**
     * Valida qué tan lejos de hoy están las fechas a aplicar (informa,
     * confirma o pide escribir el año) y avisa de días anteriores al ingreso.
     */
    guardMiniImportDates(dates, plans = null) {
        const days = (dates || []).filter(Boolean).map((date, index) => {
            const plan = plans?.[index] || this.multiDayResolver?.getDayState?.(date)?.applyPlan;
            return { date, employeeIds: (plan?.writes || []).map(write => write?.record?.employeeId).filter(Boolean) };
        });
        if (!days.length) return true;
        return this.confirmImportDates(days, { employees: this.employees });
    }

    async applyCurrentPlan() {
        if (this.summaryEditingKey || this.applyStatus === 'pending' || this.applyStatus === 'success') return null;
        try {
            const review = this.connectedReview;
            const excel = review?.consolidation.fromRevisionesExcel;
            const plan = buildMiniAttendanceApplyPlan(this.conflictPlan, {
                source: excel ? 'revisiones-excel' : 'mini',
                expectedDraftRevision: this.draft.revision,
                mergeOvertimeIntoNormal: excel ? review.consolidation.sumRevisionesOvertime === true
                    : Boolean(this.connectedReview) && this.mergeOvertimeIntoNormal
            });
            if (this.confirmingImportDates) return null;
            const gate = excel && !plan.writes.length ? true : this.guardMiniImportDates([plan.date], [plan]);
            if (gate !== true) {
                this.confirmingImportDates = true;
                try {
                    if (!(await gate)) return null;
                } finally {
                    this.confirmingImportDates = false;
                }
            }
            if (excel && this.connectedReview !== review) return null;
            this.applyStatus = 'pending';
            this.applyError = null;
            this.render();
            if (excel) {
                // Do not finish the import before the optional remembered link settles.
                if (this.revisionesAliasSave) await this.revisionesAliasSave;
                if (this.connectedReview !== review || !this.host) return null;
                this.assertCrossProjectRevisionesEnabled(review.consolidation);
                await this.guardRevisionesExcel({ dates: [plan.date], plan });
                if (this.connectedReview !== review || !this.host) return null;
                const before = review.attendanceBefore;
                this.assertCrossProjectRevisionesEnabled(review.consolidation);
                const current = toRaw(this.getRevisionesAttendance ? this.getRevisionesAttendance() : this.attendance);
                if (!before || plan.writes.some(({key}) => before.get(key) !== JSON.stringify(current[key]))) {
                    throw new Error('La asistencia cambió mientras revisabas este día. Vuelve a abrir el Excel.');
                }
            }
            const result = await this.applyPlan(plan, {
                announce: excel ? 'Asistencia de Revisiones importada' : 'Asistencia de Mini importada',
                ...(excel ? { confirmLocalSave: true } : {})
            });
            this.applyResult = result;
            this.applyStatus = 'success';
            if (excel && plan.writes.some(write => write.revisionesForce)) {
                review.forcedApplied ??= new Set();
                plan.writes.filter(write => write.revisionesForce).forEach(write => review.forcedApplied.add(write.key));
            }
            if (this.connectedReview) await this.recordConnectedDayApplied(plan.date);
            this.render();
            return result;
        } catch (error) {
            this.applyError = error;
            this.applyStatus = 'error';
            this.render();
            return null;
        }
    }

    async applyAndAdvanceRevisiones() {
        const review = this.connectedReview;
        const host = this.host;
        const date = this.connectedReviewDate();
        const result = await this.applyCurrentPlan();
        if (!host || this.host !== host || this.connectedReview !== review) return;
        if (!result) {
            if (this.applyStatus === 'error') {
                host.querySelector('.mini-import-excel-footer [data-mini-action="apply"]')?.focus({ preventScroll: true });
            }
            return;
        }
        const remaining = this.connectedReviewRemainingDates();
        if (remaining.length) {
            this.excelDayNotice = result.appliedCount
                ? `${displayDate(date)}: ${result.appliedCount} ${result.appliedCount === 1 ? 'jornada guardada' : 'jornadas guardadas'}.`
                : `${displayDate(date)}: continuaste sin cambios.`;
            this.nextConnectedReviewDay();
        } else {
            await this.completeConnectedDayReview();
        }
        this.resetReviewViewport();
        if (this.host !== host) return;
        const focus = host.querySelector(this.stage === 'paste'
            ? '[data-mini-action="choose-excel"]' : '.mini-import-topbar-subtitle');
        if (focus && this.stage !== 'paste') focus.tabIndex = -1;
        focus?.focus({ preventScroll: true });
    }

    renderOvertimeMergeOption({ excel = false, disabled = false } = {}) {
        const option = element('label', null, {
            className: 'mini-import-overtime-option',
            dataset: { miniMergeOvertimeOption: '' }
        });
        const checkbox = element('input', null, {
            type: 'checkbox',
            checked: excel ? this.sumRevisionesOvertime : this.mergeOvertimeIntoNormal,
            dataset: excel ? { miniRevisionesMergeOvertime: '' } : { miniMergeOvertime: '' }
        });
        checkbox.disabled = disabled || this.applyStatus === 'pending' || this.applyStatus === 'success';
        const copy = element('span', null, { className: 'mini-import-overtime-option-copy' });
        copy.append(
            element('strong', 'Sumar horas extra a las horas normales al aplicar'),
            element('span', excel ? 'Activado: 5 h normales + 3 extras en SA y 8 h en Revisiones → 8 h normales, sin elegir manualmente. Desactivado: conservar normales y extras por separado. Las diferencias en el total se revisan.'
                : 'Ejemplo: 8 normales + 3 extra se guardan en SA como 11 horas normales.')
        );
        checkbox.addEventListener('change', () => {
            if (excel) this.sumRevisionesOvertime = checkbox.checked;
            else this.mergeOvertimeIntoNormal = checkbox.checked;
        });
        option.append(checkbox, copy);
        return option;
    }

    /** En «Conectados» el subtítulo dice qué día se está conciliando. */
    reviewStepSubtitle(fallback) {
        const review = this.connectedReview;
        const date = this.connectedReviewDate();
        if (!review || !date) return fallback;
        const total = review.dates.length;
        return `${review.consolidation.fromRevisionesExcel ? 'Excel de Revisiones' : 'Conectados'} · Día ${review.index + 1} de ${total} · ${displayDate(date)}`;
    }

    positionName(positionId) {
        return this.positions.find(position => position.id === positionId)?.name || positionId;
    }

    buildReviewView() {
        return buildMiniAttendanceReviewViewModel({
            draft: this.draft,
            conflictPlan: this.conflictPlan,
            employees: this.employees,
            positions: this.positions
        });
    }

    reviewItemKey(item) {
        return [...item.sourceIndexes].sort((left, right) => left - right).join('-');
    }

    automaticReviewItems(view = this.buildReviewView()) {
        const keys = new Set(this.automaticReviewKeys);
        return view.items.filter(item => keys.has(this.reviewItemKey(item)));
    }

    attentionReviewItems(view = this.buildReviewView()) {
        const automaticKeys = new Set(this.automaticReviewKeys);
        return view.items.filter(item =>
            !automaticKeys.has(this.reviewItemKey(item))
        );
    }

    openIndividualReview(keys) {
        if (['pending', 'success'].includes(this.applyStatus)) return;
        const indexes = new Set(keys.flatMap(key => String(key).split('-').map(Number)));
        const confirmed = this.buildReviewView().items.filter(item => item.confirmed &&
            item.sourceIndexes.some(index => indexes.has(index)));
        // Reopening an accepted selection starts an edit. Preserve its allocations
        // and SA/Mini decision, but require confirmation of the edited values.
        confirmed.forEach(item => item.sourceIndexes.forEach(index => {
            this.draft = reviewMiniAttendanceDraftRow(this.draft, index, { approved: false });
        }));
        if (confirmed.length) {
            this.resetApplyState();
            this.rebuildConflictPlan();
            this.conflictPlan.rows.forEach((row, rowIndex) => {
                if (!row.sourceIndexes.some(index => indexes.has(index)) || !row.existing) return;
                this.conflictPlan = reviewMiniAttendanceConflict(this.conflictPlan, rowIndex, {
                    ...row.decision, acknowledged: false, positionAllocations: row.positionAllocations
                });
            });
        }
        this.reviewStep = 'individual';
        this.individualReviewKeys = [...new Set(keys)];
        this.individualReviewMode = this.individualReviewKeys.length === 1 ? 'single' : 'queue';
        this.individualReviewSingleWasConfirmed = this.individualReviewMode === 'single' && confirmed.length > 0;
        this.reviewPageIndex = 0;
        this.render();
        this.resetReviewViewport();
    }

    visibleReviewItems(view = this.buildReviewView()) {
        const sourceIndexes = new Set(this.individualReviewKeys.flatMap(key =>
            String(key).split('-').map(Number).filter(Number.isInteger)
        ));
        return view.items.filter(item =>
            item.sourceIndexes.some(sourceIndex => sourceIndexes.has(sourceIndex))
        );
    }

    clampReviewPage(view = this.buildReviewView()) {
        const items = this.visibleReviewItems(view);
        this.reviewPageIndex = items.length
            ? Math.min(Math.max(this.reviewPageIndex, 0), items.length - 1)
            : 0;
        return items;
    }

    resetReviewViewport() {
        const modalBody = this.host?.closest('.modal-body');
        if (modalBody) modalBody.scrollTop = 0;
        if (this.modal?.element) this.modal.element.scrollTop = 0;
    }

    showAutomaticReview() {
        this.reviewStep = 'automatic';
        this.reviewPageIndex = 0;
        this.render();
        this.resetReviewViewport();
    }

    setReviewPage(index) {
        const items = this.visibleReviewItems();
        if (!items.length) return;
        this.reviewPageIndex = Math.min(Math.max(index, 0), items.length - 1);
        this.render();
        this.resetReviewViewport();
    }

    advanceReviewPageAfter(reviewSourceIndexes) {
        const reviewedIndexes = new Set(reviewSourceIndexes);
        const items = this.visibleReviewItems();
        const retainedIndex = items.findIndex(item =>
            item.sourceIndexes.some(sourceIndex => reviewedIndexes.has(sourceIndex))
        );
        if (retainedIndex >= 0 && retainedIndex < items.length - 1) {
            this.reviewPageIndex = retainedIndex + 1;
            return;
        }
        this.reviewPageIndex = items.length
            ? Math.min(this.reviewPageIndex, items.length - 1)
            : 0;
    }

    isReviewUnitComplete(model, container) {
        return this.reviewUnitValidation(model, container).complete;
    }

    reviewUnitValidation(model, container) {
        const employeeId = container.querySelector('[data-mini-employee]')?.value || '';
        const employee = this.employees.find(candidate => candidate.id === employeeId);
        const employeeValid = isMiniAttendanceEmployeeEligible(employee);
        const selectedDecision = container
            .querySelector('[data-mini-attendance-source]:checked')?.value;
        const requiresAllocation = model.existingBreakdown.length === 0 ||
            selectedDecision === 'use_imported' || container.dataset.miniManualAdjustment === 'true';
        const allocations = this.readPositionAllocations(container);
        const totalHours = allocations.reduce((total, allocation) =>
            total + allocation.normalHours + allocation.overtimeHours, 0);
        const allocationValid = allocations.length > 0 &&
            allocations.every(allocation =>
                (employee?.positions || []).includes(allocation.positionId) &&
                Number.isFinite(allocation.normalHours) &&
                Number.isFinite(allocation.overtimeHours) &&
                allocation.normalHours >= 0 &&
                allocation.overtimeHours >= 0
            ) &&
            totalHours > 0 &&
            totalHours <= 24;
        const decisionValid = model.existingBreakdown.length === 0 ||
            Boolean(selectedDecision);
        const explicitAbsence = selectedDecision === 'use_imported' &&
            model.allocation.normalHours + model.allocation.overtimeHours === 0 &&
            totalHours === 0 && container.dataset.miniManualAdjustment !== 'true';
        const allocationRequirementMet = !requiresAllocation || allocationValid || explicitAbsence;
        const hasConflictingSourceHours = new Set(model.occurrences.map(occurrence =>
            occurrence.totalHours
        )).size > 1;
        const duplicateHoursValid = !hasConflictingSourceHours ||
            selectedDecision === 'keep_existing' ||
            Boolean(container.querySelector('[data-mini-duplicate-hour-choice]:checked'));
        return {
            complete: !model.foreignWorksite && employeeValid && allocationRequirementMet &&
                decisionValid && duplicateHoursValid,
            employeeValid,
            employeeNeedsConfirmation: !model.confirmed &&
                ['identity', 'duplicate'].includes(model.issue),
            allocationValid: allocationRequirementMet,
            decisionValid,
            duplicateHoursValid
        };
    }

    readPositionAllocations(container) {
        return [...container.querySelectorAll('[data-mini-position-allocation]')]
            .map(row => ({
                active: row.querySelector('[data-mini-target-position-option]')?.checked === true,
                positionId: row.dataset.miniPositionAllocation,
                normalHours: Number(row.querySelector('[data-mini-position-normal]')?.value),
                overtimeHours: Number(row.querySelector('[data-mini-position-overtime]')?.value)
            }))
            .filter(allocation =>
                allocation.active ||
                allocation.normalHours > 0 ||
                allocation.overtimeHours > 0
            )
            .map(({ active: _active, ...allocation }) => allocation);
    }

    assignedEmployeeIds(currentItem) {
        const currentIndexes = new Set(currentItem.sourceIndexes);
        return new Set(this.draft.rows
            .filter((row, sourceIndex) =>
                row.approved === true &&
                row.excluded !== true &&
                !currentIndexes.has(sourceIndex) &&
                row.match?.employeeId
            )
            .map(row => row.match.employeeId));
    }

    renderReview() {
        const section = element('div', null, { className: 'mini-import-review' });
        const modeEl = element('span', modeLabel(this.draft.allocationMode), {
            dataset: { miniCurrentMode: '' },
            style: 'display: none;'
        });
        section.append(modeEl);
        if (this.connectedReview?.consolidation.fromRevisionesExcel) {
            const tools = element('div', null, { className: 'mini-import-excel-day-tools' });
            const defer = actionButton('Dejar día pendiente', 'excel-defer-day', ['pending', 'success'].includes(this.applyStatus) || this.confirmingImportDates);
            defer.classList.add('mini-import-action-secondary');
            defer.title = 'No guardar ninguna jornada de este día; continuar con los demás.';
            defer.addEventListener('click', () => this.deferRevisionesDay());
            tools.append(defer); section.append(tools);
        }

        const view = this.buildReviewView();
        if (this.reviewStep === 'summary') {
            section.append(this.renderFinalSummary(view));
            return section;
        }
        if (this.reviewStep === 'automatic') {
            section.append(this.renderAutomaticReview(view));
            return section;
        }
        section.append(this.renderIndividualReview(view));
        return section;
    }

    describeRevisionesForeignRows(plan, employees = this.employees) {
        if (!this.entityScope?.enabled || !this.entityScope?.projectId) return [];
        return (plan?.rows || []).filter(row => row.key && row.foreignExisting?.record).map(row => {
            const employee = employees.find(candidate => candidate.id === row.employeeId);
            const record = row.foreignExisting.record;
            const breakdown = row.foreignExisting.breakdown || [];
            const normal = breakdown.length ? breakdown.reduce((sum, part) => sum + (Number(part.hours) || 0), 0) : Number(record.hoursWorked) || 0;
            const extra = breakdown.length ? breakdown.reduce((sum, part) => sum + (Number(part.overtimeHours) || 0), 0) : Number(record.overtimeHours) || 0;
            return { key: row.key, label: employee?.number ? `N.º ${employee.number}` : `ID ${row.employeeId}`,
                employeeName: employee?.name || row.sourceRows?.[0]?.rawName || '', employeeId: row.employeeId,
                sourceProjectId: effectiveProjectId(record, this.entityScope), explicitProjectId: record.projectId || null,
                normal, extra, imported: row.imported.normalHours + row.imported.overtimeHours };
        });
    }

    getRevisionesForeignRows() {
        if (!this.connectedReview?.consolidation.fromRevisionesExcel) return [];
        return this.describeRevisionesForeignRows(this.conflictPlan);
    }

    requestForceRevisionesRow(row, date) {
        const review = this.connectedReview;
        const matchesCurrent = () => this.host && this.connectedReview === review &&
            this.connectedReviewDate() === date && !['pending','success'].includes(this.applyStatus);
        if (!review?.consolidation.fromRevisionesExcel || !matchesCurrent()) return;
        const planRow = this.conflictPlan?.rows.find(candidate => candidate.key === row.key);
        const employee = this.employees.find(candidate => candidate.id === row.employeeId);
        if (!planRow?.foreignExisting || planRow.sourceIndexes.length !== 1 ||
            !isMiniAttendanceEmployeeEligible(employee)) return;
        let approval;
        try {
            approval = createRevisionesForceApproval({ key: row.key, record: planRow.foreignExisting.record,
                employee, scope: this.entityScope, date, actorUid: this.actorUid || 'local-device', sourceIndex: planRow.sourceIndexes[0] });
        } catch (error) {
            window.showNotification?.(error.message, 'error');
            return;
        }
        const message = `${row.label} · ${row.employeeName} · ${displayDate(date)}. La jornada está registrada en ${approval.fromProjectId} (${row.normal} h normales + ${row.extra} h extra). Si confirmas, se reemplazará ese único registro por las horas revisadas en ${approval.toProjectId}; dejará de pertenecer a la otra obra. Se conservarán las notas existentes y se añadirá una nota de auditoría. No modifica al empleado, otras fechas ni nóminas cerradas. El cambio solo se guarda al aplicar el resumen.`;
        const proceed = async () => {
            if (!matchesCurrent() || this.forceChecking) return;
            this.forceChecking = true;
            try {
                approval = {...approval, confirmedAt:Date.now()};
                await this.guardRevisionesExcel({ dates: [date], forceCandidate: approval });
                if (!matchesCurrent() || !this.conflictPlan?.rows.some(candidate => candidate.key === row.key &&
                    candidate.foreignExisting && candidate.sourceIndexes.length === 1 && candidate.sourceIndexes[0] === approval.sourceIndex)) return;
                const current = toRaw(this.getRevisionesAttendance ? this.getRevisionesAttendance() : this.attendance);
                if (!revisionesForceMatches(approval, current[row.key], this.entityScope, row.key) ||
                    review.attendanceBefore?.get(row.key) !== approval.snapshot) {
                    throw new Error('La jornada cambió mientras revisabas este día. Vuelve a abrir el Excel.');
                }
                if (this.getRevisionesAttendance) this.attendance = this.getRevisionesAttendance();
                review.forceApprovals ??= new Map();
                review.forceApprovals.set(row.key, approval);
                this.resetApplyState();
                this.rebuildConflictPlan();
                this.openIndividualReview([planRow.sourceIndexes.join('-')]);
            } catch (error) {
                window.showNotification?.(error.message, 'error');
                this.excelDayNotice = error.message;
                if (matchesCurrent()) this.render();
            } finally { this.forceChecking = false; }
        };
        if (window.showConfirm) {
            window.showConfirm({ title: 'Forzar jornada en esta obra', message: escapeHTML(message), confirmText: 'Confirmar excepción',
                cancelText: 'Cancelar', type: 'danger', onConfirm: proceed });
        } else if (window.confirm?.(message)) void proceed();
    }

    revokeRevisionesForce(row) {
        const review = this.connectedReview;
        if (!review?.forceApprovals?.has(row.key) || ['pending','success'].includes(this.applyStatus)) return;
        review.forceApprovals.delete(row.key);
        for (const index of row.sourceIndexes) {
            this.draft = reviewMiniAttendanceDraftRow(this.draft, index, { approved:false });
        }
        this.resetApplyState();
        this.rebuildConflictPlan();
        this.showAutomaticReview();
    }

    renderRevisionesForeignDetails(rows, date, { allowReview = false } = {}) {
        const list = element('div', null, { className: 'mini-import-foreign-records' });
        for (const row of rows) {
            const card = element('div', null, { className: 'mini-import-foreign-record', dataset: { miniForeignRecord: row.key } });
            card.append(element('strong', row.label + (row.employeeName ? ' · ' + row.employeeName : '')),
                element('span', displayDate(date) + (row.normal != null ? ' · Otra obra: ' + row.normal + ' h normales + ' + row.extra + ' h extra · Excel: ' + row.imported + ' h' : '')),
                element('small', row.sourceProjectId ? 'Obra registrada: ' + row.sourceProjectId + (row.explicitProjectId ? '' : ' (predeterminada, sin obra explícita)') : row.reason || 'Obra no válida'),
                element('small', 'Obra abierta: ' + (this.saProjectId || this.entityScope?.projectId || 'sin identificar')),
                element('small', 'Registro: ' + row.key));
            if (allowReview) {
                const planRow = this.conflictPlan?.rows.find(candidate => candidate.key === row.key);
                const item = planRow && this.buildReviewView().items.find(candidate =>
                    candidate.sourceIndexes.some(index => planRow.sourceIndexes.includes(index)));
                if (item) {
                    const change = actionButton('Revisar vínculo de empleado', 'review-foreign-record');
                    change.classList.add('mini-import-action-secondary');
                    change.addEventListener('click', () => {
                        if (this.getRevisionesAttendance) this.attendance = this.getRevisionesAttendance();
                        this.rebuildConflictPlan();
                        this.openIndividualReview([this.reviewItemKey(item)]);
                    });
                    card.append(change);
                    if (planRow.sourceIndexes.length === 1 && row.sourceProjectId &&
                        isMiniAttendanceEmployeeEligible(this.employees.find(employee => employee.id === row.employeeId))) {
                        const force = actionButton('Forzar en esta obra', 'force-revisiones-row');
                        force.classList.add('mini-import-action-secondary');
                        force.addEventListener('click', () => this.requestForceRevisionesRow(row, date));
                        card.append(force);
                    }
                }
            }
            list.append(card);
        }
        list.append(element('p', 'El mismo identificador de empleado y fecha no admite dos jornadas independientes. Si corresponde a otra ficha de la obra abierta, revisa su vínculo. Cambiar el vínculo no mueve ni borra el registro de la otra obra.', { className: 'mini-import-help' }));
        return list;
    }

    omitRevisionesScopeRows(rows, date) {
        if (!this.connectedReview?.consolidation.fromRevisionesExcel || this.connectedReviewDate() !== date ||
            this.conflictPlan?.date !== date || ['pending', 'success'].includes(this.applyStatus)) return;
        const keys = new Set(rows.map(row => row.key));
        const affected = this.conflictPlan.rows.filter(row => keys.has(row.key));
        if (!keys.size || affected.length !== keys.size) return;
        const sourceIndexes = new Set(affected.flatMap(row => row.sourceIndexes));
        if (!sourceIndexes.size) return;
        // Only exclude rows from the in-memory draft. Never touch attendance or
        // bypass the apply guard. All remaining decisions are revalidated.
        for (const index of sourceIndexes) this.draft = excludeMiniAttendanceDraftRow(this.draft, index);
        const review = this.connectedReview;
        review.scopeOmissions ??= new Map();
        for (const row of rows) review.scopeOmissions.set(row.key, { date, label: row.label });
        this.resetApplyState();
        this.rebuildConflictPlan();
        this.excelDayNotice = `${affected.length} ${affected.length === 1 ? 'jornada excluida' : 'jornadas excluidas'} del Excel por obra. No se modificó su registro en SA.`;
        if (this.conflictPlan.hasBlockingIssues) this.showAutomaticReview();
        else this.showFinalSummary();
    }

    renderRevisionesOmitScopeAction(rows, date, { early = false } = {}) {
        if (!rows.length) return null;
        const box = element('div', null, { className: 'mini-import-test-banner mini-import-scope-warning' });
        if (early) {
            const labels = rows.slice(0, 3).map(row => row.label).join(', ');
            box.append(element('p', `Jornadas de otra obra en este día: ${labels}${rows.length > 3 ? ` y ${rows.length - 3} más` : ''}. Solo se pueden reasignar con una excepción explícita.`));
        }
        box.append(this.renderRevisionesForeignDetails(rows, date, { allowReview: true }));
        box.append(element('p', 'Puedes omitir los registros afectados (sin modificarlos), revisar el vínculo o confirmar una excepción individual.'));
        const omit = actionButton(`Omitir ${rows.length} ${rows.length === 1 ? 'jornada bloqueada' : 'jornadas bloqueadas'}`, 'omit-revisiones-scope');
        omit.classList.add('mini-import-action-secondary');
        omit.addEventListener('click', () => this.omitRevisionesScopeRows(rows, date));
        box.append(omit);
        return box;
    }

    renderAutomaticReview(view) {
        const panel = element('section', null, {
            className: 'mini-import-automatic-review',
            dataset: { miniAutomaticReview: '' }
        });
        panel.append(renderTopbar(3, 4, 'Importar asistencia desde Mini', this.reviewStepSubtitle('Paso 3 · Conciliación'), 'CONCILIACIÓN', () => this.close()));
        const content = element('div', null, { className: 'mini-import-content-gutter' });

        const foreign = this.getRevisionesForeignRows();
        const scopeWarning = this.renderRevisionesOmitScopeAction(foreign, this.connectedReviewDate(), { early: true });
        if (scopeWarning) content.append(scopeWarning);
        for (const row of this.conflictPlan.rows.filter(candidate => candidate.forcedWorksite)) {
            const warning = element('div', null, {className:'mini-import-test-banner mini-import-scope-warning'});
            const employee = this.employees.find(candidate => candidate.id === row.employeeId);
            warning.append(element('p', `Excepción confirmada · ${employee?.number || row.employeeId} · ${row.forcedWorksite.fromProjectId} → ${row.forcedWorksite.toProjectId}. Se añadirá una nota al aplicar.`));
            const undo = actionButton('Cancelar excepción', 'revoke-revisiones-force');
            undo.classList.add('mini-import-action-secondary');
            undo.addEventListener('click', () => this.revokeRevisionesForce(row));
            warning.append(undo);
            content.append(warning);
        }

        const automaticItems = this.automaticReviewItems(view);
        const attentionItems = this.attentionReviewItems(view);
        const pendingAttentionItems = attentionItems.filter(item => !item.confirmed);
        if (this.connectedReview?.consolidation.fromRevisionesExcel && this.excelDayNotice) {
            content.append(element('p', this.excelDayNotice, { className: 'mini-import-help', role: 'status' }));
        }
        const resolvedAttentionCount = attentionItems.length - pendingAttentionItems.length;
        const identicalCount = this.conflictPlan.rows.filter(row => row.keptIdentical && row.decision.action === 'keep_existing').length;
        if (identicalCount) content.append(element('p', `Coinciden con SA y no se modificarán: ${identicalCount}.`, { className: 'mini-import-help' }));
        const normalizedCount = this.conflictPlan.rows.filter(row => row.autoNormalizedEqualTotal).length;
        if (normalizedCount) content.append(element('p',
            `Mismo total: ${normalizedCount} jornadas se ajustarán automáticamente ${this.connectedReview?.consolidation.sumRevisionesOvertime === true ? 'a horas normales' : 'al desglose de Revisiones'}.`,
            { className: 'mini-import-help' }));

        const execCard = element('div', null, {
            className: 'mini-import-executive-card',
            dataset: { miniExecutiveReconciliation: '' }
        });
        const stats = element('div', null, { className: 'mini-import-executive-stats' });

        const readyBox = element('div', null, { className: 'mini-import-stat-box is-ready' });
        const readyIcon = element('div', null, { className: 'mini-import-stat-icon' });
        readyIcon.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>`;
        const readyContent = element('div');
        readyContent.append(
            element('div', String(automaticItems.length), { className: 'mini-import-stat-number' }),
            element('div', 'Empleados listos para aplicar', { className: 'mini-import-stat-label' })
        );
        readyBox.append(readyIcon, readyContent);

        const attentionBox = element('div', null, { className: 'mini-import-stat-box is-attention' });
        const attentionIcon = element('div', null, { className: 'mini-import-stat-icon' });
        attentionIcon.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
        const attentionContent = element('div');
        attentionContent.append(
            element('div', String(pendingAttentionItems.length), { className: 'mini-import-stat-number' }),
            element('div', pendingAttentionItems.length === 0 ? 'Sin advertencias pendientes' : 'Requieren atención', { className: 'mini-import-stat-label' })
        );
        attentionBox.append(attentionIcon, attentionContent);

        stats.append(readyBox, attentionBox);
        execCard.append(stats);

        const toggleWrap = element('div', null, { className: 'mini-import-detailed-view-toggle' });
        const openDetailedBtn = actionButton(
            this.showDetailedTable
                ? '← Volver a la vista ejecutiva'
                : `Ver listado detallado en tabla (${view.items.length}) →`,
            this.showDetailedTable ? 'close-detailed-table' : 'open-detailed-table'
        );
        openDetailedBtn.classList.add(this.showDetailedTable ? 'mini-import-action-secondary' : 'mini-import-inspect-btn');
        openDetailedBtn.addEventListener('click', () => {
            this.showDetailedTable = !this.showDetailedTable;
            this.render();
        });
        toggleWrap.append(openDetailedBtn);
        execCard.append(toggleWrap);
        content.append(execCard);

        const detailedSection = element('div', null, {
            className: 'mini-import-detailed-section'
        });
        if (!this.showDetailedTable) {
            detailedSection.hidden = true;
        }

        const detailedHeading = element('div', null, { className: 'mini-import-step-header' });
        detailedHeading.append(
            element('h3', 'Listado detallado de conciliación'),
            element(
                'p',
                'Primero confirma las coincidencias claras. Después resuelve únicamente ' +
                    'las filas que tienen una advertencia.',
                { className: 'mini-import-help' }
            )
        );
        detailedSection.append(detailedHeading);
        const readyHeading = element('div', null, {
            className: 'mini-import-reconciliation-heading'
        });
        const readyHeadingCopy = element('div', null, {
            className: 'mini-import-reconciliation-copy'
        });
        readyHeadingCopy.append(
            element('h4', `Listos para aceptar (${automaticItems.length})`),
            element('span', `Se aplicarán las horas importadas desde ${this.reviewSourceLabel()}`)
        );
        const acceptAllReady = actionButton(
            `Aceptar todos con ${this.reviewSourceLabel()}`,
            'accept-all-ready',
            automaticItems.length === 0
        );
        acceptAllReady.classList.add('mini-import-action-primary');
        acceptAllReady.addEventListener('click', () =>
            this.acceptAllReadyMatches(panel)
        );
        readyHeading.append(readyHeadingCopy, acceptAllReady);
        detailedSection.append(readyHeading);
        const table = element('table', null, {
            className: 'mini-import-rows mini-import-auto-table',
            dataset: { miniAutomaticTable: '' }
        });
        const labels = [this.reviewSourceLabel(), 'Empleado en SA', 'Horas', 'Cargo', 'Estado', 'Decisión'];
        const head = element('thead');
        const headingRow = element('tr');
        labels.forEach(label => headingRow.append(element('th', label, { scope: 'col' })));
        head.append(headingRow);
        const body = element('tbody');
        automaticItems.forEach(item => {
            const occurrence = item.occurrences[0] || {};
            const key = this.reviewItemKey(item);
            const row = element('tr', null, {
                dataset: { miniAutomaticRow: key }
            });
            const miniIdentity = `${occurrence.number} · ${occurrence.name}`;
            const localIdentity = item.employee
                ? `${item.employee.number} · ${item.employee.name}`
                : 'Sin empleado';
            const totalHours = item.allocation.normalHours + item.allocation.overtimeHours;
            const position = item.targetPositionOptions.find(option =>
                option.id === item.targetPositionId
            ) || item.targetPositionOptions[0];
            const readyType = item.readyReason?.type || (item.confirmed ? 'confirmed' : 'ready');
            const readyLabel = item.readyReason?.label || (item.confirmed ? 'Confirmado' : 'Listo');
            const readyReason = element('span', readyLabel, {
                className: `mini-import-ready-reason is-${readyType}`,
                dataset: { miniReadyReason: readyType }
            });
            const decision = element('div', null, {
                className: 'mini-import-segmented mini-import-auto-choice',
                role: 'radiogroup',
                'aria-label': `Decisión para ${miniIdentity}`
            });
            [
                ['accept', 'Aceptar'],
                ['modify', 'Modificar']
            ].forEach(([value, labelText]) => {
                const id = `mini-auto-${this.controlId}-${key}-${value}`;
                const label = element('label', null, { htmlFor: id });
                label.append(
                    element('input', null, {
                        id,
                        type: 'radio',
                        name: `mini-auto-${this.controlId}-${key}`,
                        value,
                        checked: (this.automaticReviewChoices.get(key) || 'accept') === value,
                        dataset: { miniAutoChoice: key }
                    }),
                    element('span', labelText)
                );
                decision.append(label);
            });
            const edit = element('button', null, {
                type: 'button', className: 'mini-import-summary-edit-button',
                dataset: {miniAction:'edit-ready-hours',miniReadyKey:key},
                'aria-label': `Editar horas de ${localIdentity}`,
                title: 'Editar horas'
            });
            edit.append(element('strong', localIdentity), pencilSvg());
            edit.disabled = ['pending','success'].includes(this.applyStatus);
            edit.addEventListener('click', () => this.openIndividualReview([key]));
            const values = [
                miniIdentity,
                item.employee && item.targetPositionOptions.length && !item.foreignWorksite ? edit : localIdentity,
                item.decision?.manualBase
                    ? `${item.appliedAllocation.normalHours + item.appliedAllocation.overtimeHours} h · Ajuste manual`
                    : `${totalHours} h`,
                position?.name || 'Sin cargo',
                readyReason,
                decision
            ];
            values.forEach((value, index) => {
                const cell = element('td', null, { dataset: { label: labels[index] } });
                if (value instanceof Node) cell.append(value);
                else cell.textContent = value;
                row.append(cell);
            });
            body.append(row);
        });
        table.append(head, body);
        detailedSection.append(table);
        if (!automaticItems.length) {
            table.hidden = true;
            detailedSection.append(element(
                'p',
                'No hay filas que puedan confirmarse automáticamente.',
                { className: 'mini-import-empty-table' }
            ));
        }
        const attentionHeading = element('div', null, {
            className: 'mini-import-reconciliation-heading'
        });
        attentionHeading.append(
            element('h4', `Requieren atención (${pendingAttentionItems.length})`, {
                dataset: { miniAttentionHeading: '' }
            }),
            element(
                'span',
                resolvedAttentionCount
                    ? `${resolvedAttentionCount} resuelto${resolvedAttentionCount === 1 ? '' : 's'}`
                    : 'SA necesita una decisión',
                { dataset: { miniAttentionResolution: '' } }
            )
        );
        detailedSection.append(
            attentionHeading,
            this.renderAttentionReviewTable(attentionItems, pendingAttentionItems)
        );
        content.append(detailedSection);

        const attentionCount = pendingAttentionItems.length;
        const note = element(
            'p',
            attentionCount
                ? `${attentionCount} empleado${attentionCount === 1 ? '' : 's'} ` +
                    `${attentionCount === 1 ? 'pasará' : 'pasarán'} a ` +
                    'revisión individual después de aceptar esta tabla.'
                : 'Todas las filas están listas para pasar al resumen final.',
            { className: 'mini-import-next-action', dataset: { miniAutomaticHint: '' } }
        );
        const back = actionButton('Volver', 'back-review');
        back.classList.add('mini-import-action-secondary');
        back.disabled = this.applyStatus === 'pending' || this.applyStatus === 'success';
        back.addEventListener('click', () => {
            // «Conectados» no tiene paso de pegado/validación: vuelve a la
            // bandeja y la importación queda para continuar.
            if (this.connectedReview) {
                this.leaveConnectedReview();
                return;
            }
            this.stage = 'setup';
            this.render();
        });

        const accept = actionButton('', 'accept-automatic');
        accept.classList.add('mini-import-action-primary');
        panel.addEventListener('change', event => {
            const input = event.target;
            if (input.matches?.('[data-mini-auto-choice]:checked')) {
                this.automaticReviewChoices.set(input.dataset.miniAutoChoice, input.value);
            }
            this.syncAutomaticReviewStatus(panel);
        });
        accept.addEventListener('click', () => this.acceptAutomaticMatches(panel));

        const footer = element('div', null, { className: 'mini-import-footer' });
        footer.append(back, accept);
        content.append(note);
        panel.append(content, footer);
        this.syncAutomaticReviewStatus(panel, view);
        return panel;
    }

    syncAutomaticReviewStatus(panel, view = this.buildReviewView()) {
        const attentionItems = this.attentionReviewItems(view);
        const pendingCount = attentionItems.filter(item => !item.confirmed).length;
        const resolvedCount = attentionItems.length - pendingCount;
        const heading = panel.querySelector('[data-mini-attention-heading]');
        const resolution = panel.querySelector('[data-mini-attention-resolution]');
        const hint = panel.querySelector('[data-mini-automatic-hint]');
        const accept = panel.querySelector('[data-mini-action="accept-automatic"]');
        if (heading) heading.textContent = `Requieren atención (${pendingCount})`;
        if (resolution) {
            resolution.textContent = resolvedCount
                ? `${resolvedCount} resuelto${resolvedCount === 1 ? '' : 's'}`
                : 'SA necesita una decisión';
        }
        if (hint) {
            hint.textContent = pendingCount
                ? `${pendingCount} empleado${pendingCount === 1 ? '' : 's'} ` +
                    `${pendingCount === 1 ? 'pasará' : 'pasarán'} a ` +
                    'revisión individual después de aceptar esta tabla.'
                : 'Todas las filas están listas para pasar al resumen final.';
        }
        if (accept) {
            const modifyCount = panel.querySelectorAll(
                '[data-mini-auto-choice]:checked[value="modify"]'
            ).length;
            accept.textContent = !pendingCount && !modifyCount
                ? 'Aceptar y revisar resumen'
                : 'Aceptar selección y continuar';
        }
    }

    refreshAttentionReviewTable() {
        const panel = this.host?.querySelector('[data-mini-automatic-review]');
        const current = panel?.querySelector('[data-mini-attention-table]');
        if (!panel || !current) return;
        const modalBody = current.closest('.modal-body');
        const scrollTop = modalBody?.scrollTop;
        const view = this.buildReviewView();
        const items = this.attentionReviewItems(view);
        const pendingItems = items.filter(item => !item.confirmed);
        current.replaceWith(this.renderAttentionReviewTable(items, pendingItems));
        this.syncAutomaticReviewStatus(panel, view);
        if (modalBody && Number.isFinite(scrollTop)) modalBody.scrollTop = scrollTop;
    }

    renderAttentionReviewTable(items, pendingItems = items.filter(item => !item.confirmed)) {
        const wrapper = element('div', null, {
            className: 'mini-import-attention-table-wrap',
            dataset: { miniAttentionTable: '' }
        });
        if (!items.length) {
            wrapper.append(element(
                'p',
                'No hay advertencias pendientes.',
                { className: 'mini-import-empty-table' }
            ));
            return wrapper;
        }
        const labels = [this.reviewSourceLabel(), 'Empleado en SA', 'Horas', 'Estado', 'Acción'];
        const table = element('table', null, {
            className: 'mini-import-rows mini-import-attention-table'
        });
        const head = element('thead');
        const headingRow = element('tr');
        labels.forEach(label => headingRow.append(element('th', label, { scope: 'col' })));
        head.append(headingRow);
        const body = element('tbody');
        items.forEach(item => {
            const occurrence = item.occurrences[0] || {};
            const key = this.reviewItemKey(item);
            const row = element('tr', null, {
                className: item.confirmed
                    ? 'is-resolved'
                    : `has-${item.problemSummary.severity}-problems`,
                dataset: {
                    miniAttentionRow: key,
                    miniAttentionStatus: item.confirmed ? 'resolved' : 'pending',
                    miniProblemSeverity: item.problemSummary.severity
                }
            });
            const isInactiveUnconfirmed = item.isInactive && !item.confirmed;
            const action = actionButton(
                item.confirmed ? 'Modificar' : isInactiveUnconfirmed ? 'Resolver' : item.canIgnore ? 'Ignorar' : 'Resolver',
                item.confirmed
                    ? 'edit-resolved-attention'
                    : isInactiveUnconfirmed ? 'edit-attention' : item.canIgnore ? 'ignore-attention' : 'edit-attention'
            );
            action.classList.add(item.canIgnore && !item.confirmed && !isInactiveUnconfirmed
                ? 'mini-import-action-secondary'
                : 'mini-import-action-primary');
            if (item.confirmed) {
                action.prepend(pencilSvg());
                action.title = 'Modificar horas';
                action.setAttribute('aria-label', `Modificar horas de ${item.employee?.name || occurrence.name}`);
                action.addEventListener('click', () => this.openIndividualReview([key]));
            } else if (isInactiveUnconfirmed) {
                action.addEventListener('click', () => this.openIndividualReview([key]));
            } else if (item.canIgnore) {
                action.addEventListener('click', () => this.requestIgnoreReviewUnit(item));
            } else {
                action.addEventListener('click', () => this.openIndividualReview([key]));
            }
            const status = element('div', null, {
                className: 'mini-import-problem-status'
            });
            if (item.confirmed) {
                status.append(resolvedCheckSvg('Resuelto'));
            } else {
                status.append(element(
                    'span',
                    item.problemSummary.label,
                    {
                        className: `mini-import-status-badge is-${item.problemSummary.severity}`,
                        title: item.problems.map(problem => problem.message).join(' ')
                    }
                ));
                status.append(element('small', item.nextAction));
            }
            const hours = this.renderAttentionHoursChoice(item);
            const actionGroup = element('div', null, { className: 'mini-import-excel-row-actions' });
            actionGroup.append(action);
            if (this.connectedReview?.consolidation.fromRevisionesExcel && !item.confirmed) {
                const defer = actionButton('Dejar pendiente', 'excel-defer-row');
                defer.classList.add('mini-import-action-secondary');
                defer.addEventListener('click', () => this.deferRevisionesUnit(item));
                actionGroup.append(defer);
            }
            const values = [
                `${occurrence.number} · ${occurrence.name}`,
                item.employee
                    ? `${item.employee.number} · ${item.employee.name}`
                    : 'Sin coincidencia',
                hours,
                status,
                this.connectedReview?.consolidation.fromRevisionesExcel ? actionGroup : action
            ];
            values.forEach((value, index) => {
                const cell = element('td', null, { dataset: { label: labels[index] } });
                if (value instanceof Node) cell.append(value);
                else cell.textContent = value;
                row.append(cell);
            });
            body.append(row);
        });
        table.append(head, body);
        const bulkItems = (this.connectedReview?.consolidation.fromRevisionesExcel ? pendingItems : items).filter(item => item.existingBreakdown.length > 0);
        if (bulkItems.length) {
            const bulkActions = element('div', null, {
                className: 'mini-import-attention-bulk',
                dataset: { miniAttentionBulk: '' }
            });
            bulkActions.append(element(
                'span',
                `Cambiar las horas de ${bulkItems.length} ` +
                    `${bulkItems.length === 1 ? 'fila' : 'filas'} con datos en SA`
            ));
            const blankCount = bulkItems.filter(item => item.sourceBlank).length;
            const marked = bulkItems.filter(item => !item.sourceBlank);
            const useMini = actionButton(blankCount ? `Usar ${this.reviewSourceLabel()} en marcas` : `Usar ${this.reviewSourceLabel()} en todos`, 'use-mini-all', !marked.length);
            if (blankCount) bulkActions.append(element('small', `${blankCount} sin marca: elige ausencia en cada fila o conserva SA en todos.`, {className:'mini-import-help'}));
            const useSa = actionButton('Usar SA en todos', 'use-sa-all');
            useMini.classList.add('mini-import-action-primary');
            useSa.classList.add('mini-import-action-secondary');
            useMini.addEventListener('click', () =>
                this.chooseAllAttentionSources(marked, 'use_imported')
            );
            useSa.addEventListener('click', () =>
                this.chooseAllAttentionSources(bulkItems, 'keep_existing')
            );
            bulkActions.append(useMini, useSa);
            wrapper.append(bulkActions);
        }
        wrapper.append(table);
        if (pendingItems.length) {
            const reviewAll = actionButton(
                `Revisar todos los pendientes (${pendingItems.length})`,
                'review-all-attention'
            );
            reviewAll.classList.add('mini-import-action-secondary');
            reviewAll.addEventListener('click', () => this.openIndividualReview(
                pendingItems.map(item => this.reviewItemKey(item))
            ));
            wrapper.append(reviewAll);
        }
        return wrapper;
    }

    renderAttentionHoursChoice(item) {
        const miniTotal = item.allocation.normalHours + item.allocation.overtimeHours;
        if (this.connectedReview?.consolidation.fromRevisionesExcel && item.autoNormalizedEqualTotal) {
            return element('span', `Automático · ${item.appliedAllocation.normalHours} normales + ${item.appliedAllocation.overtimeHours} extra`,
                {className:'mini-import-manual-inline',dataset:{miniAutoNormalized:''}});
        }
        if (this.connectedReview?.consolidation.fromRevisionesExcel && item.keptIdentical) {
            return element('span', `Coincide · ${miniTotal} h · Sin cambios`);
        }
        if (item.foreignWorksite) return element('span', item.sourceBlank ? 'Excel sin marca · Bloqueada por obra' : `${miniTotal} h de Revisiones · Bloqueada por obra`);
        if (!item.existingBreakdown.length) {
            return element('span', `${miniTotal} h de ${this.reviewSourceLabel()}`);
        }
        const saTotal = item.existingBreakdown.reduce((total, allocation) =>
            total + allocation.hours + allocation.overtimeHours, 0);
        const key = this.reviewItemKey(item);
        const field = element('fieldset', null, {
            className: 'mini-import-inline-source',
            dataset: { miniInlineSource: key }
        });
        field.append(element('legend', item.sourceBlank ? 'Sin marca en Excel · elegir' : 'Horas a usar'));
        if (item.decision?.manualBase) {
            const applied = item.positionAllocations.reduce((sum, part) => sum + part.normalHours + part.overtimeHours, 0);
            field.append(element('small', `Ajuste manual: ${applied} h`, {className:'mini-import-manual-inline'}));
        }
        [
            ['use_imported', item.sourceBlank ? 'Registrar 0 h' : `${this.reviewSourceLabel()} ${miniTotal} h`],
            ['keep_existing', `SA ${saTotal} h`]
        ].forEach(([value, labelText]) => {
            const id = `mini-inline-source-${this.controlId}-${key}-${value}`;
            const label = element('label', null, { htmlFor: id });
            const input = element('input', null, {
                id,
                type: 'radio',
                name: `mini-inline-source-${this.controlId}-${key}`,
                value,
                checked: item.decision?.acknowledged === true && !item.decision.manualBase &&
                    item.decision.action === value,
                dataset: { miniAttentionSource: value }
            });
            input.addEventListener('change', () => {
                if (input.checked) this.chooseAttentionSource(item, value);
            });
            label.append(input, element('span', labelText));
            field.append(label);
        });
        return field;
    }

    chooseAttentionSource(item, action) {
        this.chooseAllAttentionSources([item], action);
    }

    chooseAllAttentionSources(items, action) {
        const candidates = items.filter(item => item.existingBreakdown.length > 0 && !item.autoNormalizedEqualTotal && !item.keptIdentical);
        if (!candidates.length) return;
        if (action === 'use_imported') {
            candidates.forEach(item => item.sourceIndexes.forEach(sourceIndex => {
                this.draft = reviewMiniAttendanceDraftRow(this.draft, sourceIndex, {
                    approved: true
                });
            }));
            this.rebuildConflictPlan();
        }
        candidates.forEach(item => {
            const rowIndex = this.conflictPlan.rows.findIndex(row =>
                row.sourceIndexes.some(sourceIndex => item.sourceIndexes.includes(sourceIndex))
            );
            if (rowIndex < 0) return;
            const row = this.conflictPlan.rows[rowIndex];
            const fresh = row.decision.manualBase && action === 'use_imported'
                ? createMiniAttendanceConflictPlan(this.draft, toRaw(this.attendance), {positions: toRaw(this.positions)})
                    .rows.find(candidate => candidate.key === row.key)
                : null;
            this.conflictPlan = reviewMiniAttendanceConflict(this.conflictPlan, rowIndex, {
                action,
                acknowledged: true,
                positionAllocations: fresh?.positionAllocations || row.positionAllocations,
                collapseAcknowledged: action === 'use_imported' &&
                    (row.existing?.breakdown.length || 0) > 1
            });
        });
        this.resetApplyState();
        this.refreshAttentionReviewTable();
    }

    renderIndividualReview(view) {
        const section = element('section', null, {
            className: 'mini-import-individual-review',
            dataset: { miniIndividualReview: '' }
        });

        const visibleItems = this.clampReviewPage(view);
        const unresolvedAllItems = view.items.filter(item => !item.confirmed);
        const allReviewsComplete = unresolvedAllItems.length === 0 &&
            !this.conflictPlan.hasBlockingIssues;
        const currentIndex = this.reviewPageIndex;
        const currentItem = visibleItems[currentIndex];

        const review = this.connectedReview;
        const excelDay = review?.consolidation.fromRevisionesExcel && this.connectedReviewDate();
        const topbar = renderTopbar(
            3,
            4,
            this.individualReviewMode === 'single' ? 'Modificar asistencia' : 'Resolución de pendientes',
            visibleItems.length ? `Empleado ${currentIndex + 1} de ${visibleItems.length}` : '',
            'CONFLICTOS',
            () => this.close(),
            excelDay ? {centerDate:displayDate(excelDay),
                dayText:`Día ${review.index+1}/${review.dates.length} · ${this.connectedReviewRemainingDates().length} ${this.connectedReviewRemainingDates().length === 1 ? 'día restante' : 'días restantes'}`} : null
        );
        if (excelDay) topbar.classList.add('has-excel-day');
        section.append(topbar);

        const summary = element('p', null, {
            className: 'mini-import-review-summary-line',
            dataset: { miniReviewSummary: '' }
        });
        summary.textContent = `${view.summary.total} personas · ` +
            `${view.summary.needsAttention} ` +
            `${view.summary.needsAttention === 1 ? 'requiere' : 'requieren'} atención · ` +
            `${view.summary.confirmed} confirmadas · ${view.summary.ignored} ignoradas`;

        if (visibleItems.length) {
            const scrollContent = element('div', null, {
                className: 'mini-import-review-scroll-content'
            });

            const statusBar = element('div', null, {
                className: 'mini-import-review-status-bar'
            });
            const progress = element('div', null, {
                className: 'mini-import-review-progress',
                dataset: { miniReviewProgress: '' }
            });
            progress.append(
                element(
                    'strong',
                    this.individualReviewMode === 'single'
                        ? 'Edición puntual'
                        : `Empleado ${currentIndex + 1} de ${visibleItems.length}`
                ),
                element('span', currentItem.confirmed ? 'Completo' : 'Pendiente')
            );

            statusBar.append(progress, summary);
            scrollContent.append(statusBar, this.renderReviewUnit(currentItem));
            section.append(scrollContent);

            const footer = element('nav', null, {
                className: 'mini-import-footer mini-import-review-navigation',
                dataset: { miniReviewNavigation: '' },
                'aria-label': 'Navegación entre empleados'
            });

            const back = actionButton('← Volver a lista', 'back-review');
            back.classList.add('mini-import-action-secondary');
            back.disabled = this.applyStatus === 'pending' || this.applyStatus === 'success';
            back.addEventListener('click', () => {
                this.showAutomaticReview();
            });

            const previous = actionButton('Anterior', 'previous-unit', currentIndex === 0);
            previous.classList.add('mini-import-action-secondary');
            previous.addEventListener('click', () => this.setReviewPage(currentIndex - 1));

            const isLast = currentIndex === visibleItems.length - 1;
            const nextLabel = isLast && currentItem.confirmed
                ? allReviewsComplete
                    ? 'Revisar resumen'
                    : `Ir al pendiente (${unresolvedAllItems.length})`
                : 'Siguiente';
            const next = actionButton(
                nextLabel,
                'next-unit',
                !currentItem.confirmed
            );
            next.classList.add('mini-import-action-primary');
            next.addEventListener('click', () => {
                if (isLast && allReviewsComplete) {
                    this.showFinalSummary();
                    return;
                }
                if (isLast) {
                    this.openIndividualReview(
                        unresolvedAllItems.map(item => this.reviewItemKey(item))
                    );
                    return;
                }
                this.setReviewPage(currentIndex + 1);
            });

            const queueStatus = element(
                'p',
                allReviewsComplete
                    ? 'Todas las asistencias están resueltas.'
                    : `${unresolvedAllItems.length} asistencia` +
                        `${unresolvedAllItems.length === 1 ? '' : 's'} pendiente` +
                        `${unresolvedAllItems.length === 1 ? '' : 's'} de revisión.`,
                {
                    className: allReviewsComplete
                        ? 'mini-import-queue-status is-complete'
                        : 'mini-import-queue-status',
                    dataset: { miniQueueStatus: '' }
                }
            );

            const navGroup = element('div', null, { style: 'display: flex; gap: 8px; align-items: center;' });
            navGroup.append(previous, next);

            footer.append(back, queueStatus, navGroup);
            section.append(footer);
        }
        if (!visibleItems.length) {
            const empty = element('div', null, {
                className: 'mini-import-review-empty',
                dataset: { miniReviewEmpty: '' }
            });
            empty.append(element(
                'p',
                allReviewsComplete
                    ? 'La revisión está completa. Comprueba el resumen y aplica la asistencia.'
                    : `Quedan ${unresolvedAllItems.length} asistencias pendientes.`
            ));
            if (!allReviewsComplete) {
                const resume = actionButton(
                    'Continuar con pendientes',
                    'resume-pending'
                );
                resume.addEventListener('click', () => this.openIndividualReview(
                    unresolvedAllItems.map(item => this.reviewItemKey(item))
                ));
                empty.append(resume);
            }
            const footer = element('nav', null, {
                className: 'mini-import-footer mini-import-review-navigation',
                dataset: { miniReviewNavigation: '' }
            });
            const back = actionButton('← Volver a lista', 'back-review');
            back.classList.add('mini-import-action-secondary');
            back.addEventListener('click', () => this.showAutomaticReview());
            footer.append(back);
            section.append(summary, empty, footer);
        }
        const locked = this.applyStatus === 'pending' || this.applyStatus === 'success';
        if (locked) {
            section.querySelectorAll('button, input, select').forEach(control => {
                control.disabled = true;
            });
        }
        const reviewComplete = allReviewsComplete;
        if (reviewComplete || this.applyStatus !== 'idle') {
            const apply = actionButton(
                'Revisar resumen final',
                'show-summary',
                this.conflictPlan.hasBlockingIssues || locked
            );
            apply.addEventListener('click', () => this.showFinalSummary());
            section.append(apply);
        }
        const status = this.renderApplyStatus();
        if (status) section.append(status);
        return section;
    }

    summaryEditButton(key) {
        return [...(this.host?.querySelectorAll('[data-mini-action="edit-summary-hours"]') || [])]
            .find(button => button.dataset.miniSummaryKey === key);
    }

    openSummaryQuickEdit(key) {
        if (this.reviewStep !== 'summary' || this.summaryEditingKey ||
            ['pending','success'].includes(this.applyStatus) || this.confirmingImportDates) return;
        const item = this.buildReviewView().items.find(model => this.reviewItemKey(model) === key);
        if (!item?.confirmed || item.foreignWorksite || !item.employee || !item.targetPositionOptions.length) return;
        const scroll = this.host?.closest('.modal-body') || this.host;
        this.summaryEditingScroll = scroll?.scrollTop || 0;
        this.summaryEditingKey = key;
        this.render();
        const editor = this.host?.querySelector('[data-mini-summary-quick-edit="true"]');
        editor?.scrollIntoView?.({ block: 'nearest' });
        editor?.querySelector('[data-mini-position-normal]')?.focus({ preventScroll: true });
    }

    finishSummaryQuickEdit(key, saved = false) {
        if (this.summaryEditingKey !== key) return;
        this.summaryEditingKey = null;
        this.reviewStep = 'summary';
        this.render();
        const scroll = this.host?.closest('.modal-body') || this.host;
        if (scroll) scroll.scrollTop = this.summaryEditingScroll || 0;
        const button = this.summaryEditButton(key);
        button?.focus({ preventScroll: true });
        if (saved) window.showNotification?.('Horas actualizadas en el resumen. Todavía no se guardaron en SA.', 'success');
    }

    revisionesSummaryWithoutWrites() {
        const review = this.connectedReview;
        if (!review?.consolidation.fromRevisionesExcel || !review.consolidation.roster) return [];
        const date = this.conflictPlan.date;
        const byId = new Map(review.consolidation.items.filter(item => item.workDate === date)
            .map(item => [item.saEmployeeId, item]));
        const inDraft = new Set(this.draft.rows.map(row => row.consolidatedItemId));
        return review.consolidation.roster.flatMap(source => {
            const item = byId.get(source.saEmployeeId);
            // Reviewed, deferred and omitted rows already have their own workflow.
            if (inDraft.has(item?.id || JSON.stringify([source.saEmployeeId,date]))) return [];
            const zero = !!item && item.normalHours + item.overtimeHours === 0;
            if (item && !zero) return [];
            const target = review.identityOverrides?.get(source.saEmployeeId) || source.saEmployeeId;
            const employee = this.employees.find(candidate => candidate.id === target && entityInScope(candidate,this.entityScope));
            const raw = employee && this.attendance[`${employee.id}-${date}`];
            const record = raw && entityInScope(raw,this.entityScope) && raw.deletedAt == null ? raw : null;
            const hours = record ? getMiniAttendanceExistingHours(existingProjection(record)) : null;
            return [{
                mini: `${source.displayNumber} · ${source.displayName}`,
                employee: employee ? `${employee.number ?? ''} · ${employee.name ?? ''}` : 'Sin asociación',
                decision: zero ? 'Ausencia · Sin cambios' : 'Sin dato en Excel · No se modifica',
                miniHours: zero ? {normalHours:0,overtimeHours:0,totalHours:0} : null,
                saHours: hours, zero
            }];
        });
    }

    renderFinalSummary(view) {
        const section = element('section', null, {
            className: 'mini-import-final-summary',
            dataset: { miniFinalSummary: '' }
        });
        const ignoredCount = this.draft.rows.filter(row => row.excluded).length;
        const automaticKeys = new Set(
            [...this.automaticReviewChoices.entries()]
                .filter(([, choice]) => choice === 'accept')
                .map(([key]) => key)
        );
        const resolvedItems = view.items.filter(item => item.confirmed);
        const normalizedKeys = new Set(this.conflictPlan.rows.filter(row => row.autoNormalizedEqualTotal).map(row => row.key));
        const manuallyAdjustedKeys = new Set(this.conflictPlan.rows.filter(row => row.decision.manualBase || row.forcedWorksite).map(row => row.key));
        const automaticCount = resolvedItems.filter(item =>
            !manuallyAdjustedKeys.has(item.id) && (automaticKeys.has(this.reviewItemKey(item)) || normalizedKeys.has(item.id))
        ).length;
        const manualCount = resolvedItems.length - automaticCount;
        const excel = this.connectedReview?.consolidation.fromRevisionesExcel;
        const mergeOvertimeIntoNormal = excel ? this.connectedReview.consolidation.sumRevisionesOvertime === true
            : Boolean(this.connectedReview) && this.mergeOvertimeIntoNormal;
        const rowSummaries = this.conflictPlan.rows.map(row => {
            const miniHours = {...row.imported,totalHours:row.imported.normalHours + row.imported.overtimeHours};
            const saHours = getMiniAttendanceDecisionHours(row,{mergeOvertimeIntoNormal});
            const miniTotal = miniHours.totalHours;
            const saTotal = saHours.totalHours;
            const usingMini = row.decision.action === 'use_imported';
            const previous = row.forcedPrevious || row.existing;
            // A tombstone or missing record is not a live previous mark.
            const previousHours = !previous?.record || previous.record.deletedAt != null ? null
                : getMiniAttendanceExistingHours(previous);
            const hoursChanged = usingMini && (Boolean(row.forcedWorksite) || !previousHours ||
                summaryHourNumber(previousHours.normalHours) !== summaryHourNumber(saHours.normalHours) ||
                summaryHourNumber(previousHours.overtimeHours) !== summaryHourNumber(saHours.overtimeHours));
            const employee = this.employees.find(candidate => candidate.id === row.employeeId);
            const source = row.sourceRows[0] || {};
            const sourceBlank = !!source.sourceBlank;
            const model = resolvedItems.find(item => item.sourceIndexes.some(index => row.sourceIndexes.includes(index)));
            return {
                model, reviewKey: model ? this.reviewItemKey(model) : '',
                mini: `${source.rawNumber ?? ''} · ${source.rawName ?? ''}`,
                employee: employee
                    ? `${employee.number ?? ''} · ${employee.name ?? ''}`
                    : row.employeeId,
                decision: row.forcedWorksite ? 'Forzada · Cambio de obra y nota' : row.autoNormalizedEqualTotal ? (row.normalizationMode === 'split' ? 'Mismo total · Reparto de Revisiones' : 'Mismo total · Extras a normales')
                    : row.decision.manualBase ? `Ajuste manual · Base ${row.decision.manualBase === 'keep_existing' ? 'SA' : this.reviewSourceLabel()}`
                    : usingMini ? (sourceBlank && saTotal === 0 ? 'Ausencia confirmada desde vacío' : excel && saTotal === 0 ? `Ausencia · Usar ${this.reviewSourceLabel()}` : `Usar asistencia de ${this.reviewSourceLabel()}`)
                    : row.keptIdentical ? 'Coincide · Sin cambios' : sourceBlank ? 'Sin marca · Conservar SA' : 'Conservar registro de SA',
                sourceBlank, miniHours, saHours, previousHours, hoursChanged,
                foreignPrevious: Boolean(row.forcedWorksite),
                miniTotal,
                saTotal,
                difference: Math.round((saTotal - miniTotal) * 100) / 100
            };
        });
        const nonWriteRows = this.revisionesSummaryWithoutWrites();
        const unchanged = excel &&
            !this.conflictPlan.hasBlockingIssues && this.conflictPlan.rows.every(row => row.decision.action === 'keep_existing');
        const miniTotal = rowSummaries.reduce((total, row) => total + row.miniTotal, 0);
        const saTotal = rowSummaries.reduce((total, row) => total + row.saTotal, 0);
        section.append(renderTopbar(4, 4, 'Importar asistencia desde Mini', this.reviewStepSubtitle('Paso 4 · Resumen final'), 'RESUMEN', () => this.close()));
        const content = element('div', null, { className: 'mini-import-content-gutter' });
        content.append(
            element('h3', 'Resumen final'),
            element(
                'p',
                unchanged ? 'Las jornadas conservadas no se volverán a guardar.'
                    : 'Esta es la única pantalla que escribe la asistencia en SA. Revisa los totales antes de aplicar.',
                { className: 'mini-import-help' }
            )
        );
        const cards = element('div', null, { className: 'mini-import-summary-cards' });
        [
            ['Fecha', displayDate(this.conflictPlan.date)],
            ['Personas', String(view.summary.total + ignoredCount + nonWriteRows.length)],
            ['Automáticas', String(automaticCount)],
            ['Revisadas', String(manualCount)],
            ['Ignoradas', String(ignoredCount)],
            ['Pendientes', String(view.summary.needsAttention)]
        ].forEach(([label, value]) => {
            const card = element('div');
            card.append(element('span', label), element('strong', value));
            cards.append(card);
        });
        const totals = element('div', null, {
            className: 'mini-import-total-comparison',
            dataset: { miniFinalTotals: '' }
        });
        const difference = Math.round((saTotal - miniTotal) * 100) / 100;
        const aggregate = key => rowSummaries.reduce((sum, row)=>({
            normalHours:sum.normalHours + row[key].normalHours,
            overtimeHours:sum.overtimeHours + row[key].overtimeHours
        }),{normalHours:0,overtimeHours:0});
        const totalLabel = (label,total,hours) => `${label} ${summaryHourNumber(total)} h${Number(summaryHourNumber(hours.overtimeHours)) > 0 ? ' ('+summaryHourSplit(hours)+')' : ''}`;
        totals.append(
            element('span', totalLabel(`${this.reviewSourceLabel()} reportó`,miniTotal,aggregate('miniHours'))),
            element('span', totalLabel('SA aplicará',saTotal,aggregate('saHours'))),
            element(
                'strong',
                `Diferencia ${difference > 0 ? '+' : ''}${difference} h`
            )
        );
        content.append(cards, totals);
        if (nonWriteRows.length) content.append(element('p',
            'Las ausencias coincidentes y las celdas vacías sin horas en SA son informativas. Los vacíos frente a horas existentes se revisan y solo se aplican si se elige ausencia. Los totales corresponden a las jornadas comparadas.',
            {className:'mini-import-help'}));
        if (rowSummaries.some(row => row.model?.employee && row.model.targetPositionOptions.length)) {
            content.append(element('p', 'Pulsa el empleado en SA para editar sus horas. Las jornadas que cambian muestran antes → después; las extras se indican con +.', {className:'mini-import-help'}));
        }
        if (this.connectedReview && !this.connectedReview.consolidation.fromRevisionesExcel) content.append(this.renderOvertimeMergeOption());

        const labels = [this.reviewSourceLabel(), 'Empleado en SA', 'Decisión', this.reviewSourceLabel(), 'SA', 'Diferencia'];
        const table = element('table', null, {
            className: 'mini-import-rows mini-import-final-table'
        });
        const head = element('thead');
        const headingRow = element('tr');
        labels.forEach(label => headingRow.append(element('th', label, { scope: 'col' })));
        head.append(headingRow);
        const body = element('tbody');
        const locked = this.applyStatus === 'pending' || this.applyStatus === 'success' || this.confirmingImportDates;
        rowSummaries.forEach(summary => {
            const active = !!summary.reviewKey && this.summaryEditingKey === summary.reviewKey;
            const row = element('tr', null, {className: active ? 'mini-import-summary-row-editing' : '',
                dataset: {miniSummaryRow: summary.reviewKey}});

            [
                summary.mini,
                summary.employee,
                summary.decision,
                summary.sourceBlank ? '— (sin marca)' : renderSummaryHours(summary.miniHours),
                renderSummarySAHours(summary),
                `${summary.difference > 0 ? '+' : ''}${summary.difference} h`
            ].forEach((value, index) => {
                const cell = element('td', null, {dataset: {label: labels[index]}});
                if (index === 1 && summary.model?.employee && summary.model.targetPositionOptions.length && !summary.model.foreignWorksite) {
                    const edit = element('button', null, {
                        type: 'button', className: 'mini-import-summary-edit-button',
                        dataset: {miniAction:'edit-summary-hours',miniSummaryKey:summary.reviewKey},
                        disabled: locked || !!this.summaryEditingKey,
                        'aria-label': `Editar horas de ${summary.employee}`,
                        'aria-expanded': String(active)
                    });
                    edit.title = 'Editar horas';
                    edit.append(element('strong', value), pencilSvg());
                    edit.addEventListener('click', () => this.openSummaryQuickEdit(summary.reviewKey));
                    cell.append(edit);
                } else if (value instanceof Node) cell.append(value);
                else cell.textContent = value;
                row.append(cell);
            });
            body.append(row);
            if (active && summary.model) {
                const editRow = element('tr', null, {className:'mini-import-summary-editor-row'});
                const editCell = element('td', null, {colSpan:labels.length});
                editCell.append(this.renderReviewUnit(summary.model, {quickSummary:true}));
                editRow.append(editCell);
                body.append(editRow);
            }
        });
        for (const summary of nonWriteRows) {
            const row = element('tr', null, {dataset:{miniSummaryNonWrite:summary.zero ? 'zero' : 'blank'}});
            [summary.mini, summary.employee, summary.decision,
                summary.miniHours ? renderSummaryHours(summary.miniHours) : '—',
                summary.saHours ? renderSummaryHours(summary.saHours) : '—', '—'].forEach((value,index) => {
                const cell = element('td', null, {dataset:{label:labels[index]}});
                if (value instanceof Node) cell.append(value); else cell.textContent = value;
                row.append(cell);
            });
            body.append(row);
        }
        table.append(head, body);
        content.append(table);

        const back = actionButton('Volver', 'back-review');
        back.classList.add('mini-import-action-secondary');
        back.disabled = locked || !!this.summaryEditingKey;
        back.addEventListener('click', () => this.showAutomaticReview());

        const hasNextDay = excel && this.connectedReviewRemainingDates().length > 0;
        const applyLabel = excel
            ? unchanged ? (hasNextDay ? 'Continuar sin cambios' : 'Finalizar sin cambios')
                : hasNextDay ? 'Aplicar y continuar' : 'Aplicar y finalizar'
            : 'Aplicar asistencia en SA';
        const apply = actionButton(
            this.applyStatus === 'error' && !excel ? 'Reintentar aplicación' : applyLabel,
            'apply',
            this.conflictPlan.hasBlockingIssues || locked || !!this.summaryEditingKey
        );
        apply.classList.add('mini-import-action-primary');
        apply.addEventListener('click', () => excel ? this.applyAndAdvanceRevisiones() : this.applyCurrentPlan());

        const footer = element('div', null, { className: 'mini-import-footer' });
        const status = this.renderApplyStatus({ advanceAutomatically: excel });
        if (this.summaryEditingKey) footer.append(element('p', 'Guarda o cancela la edición para continuar.', {
            className: 'mini-import-help', role: 'status'
        }));
        if (excel) {
            footer.classList.add('mini-import-excel-footer');
            if (status) footer.append(status);
            if (this.applyStatus === 'error' && this.applyError?.code === 'REVIS_NONSCOPED_WRITES' &&
                this.applyError.date === this.connectedReviewDate()) {
                const omit = this.renderRevisionesOmitScopeAction(this.applyError.blockedRows || [], this.applyError.date);
                if (omit) footer.append(omit);
            }
            if (!status && this.excelDayNotice) {
                footer.append(element('p', this.excelDayNotice, { className: 'mini-import-help', role: 'status' }));
            }
            const actions = element('div', null, { className: 'mini-import-excel-footer-actions' });
            actions.append(back, apply);
            footer.append(actions);
        } else {
            footer.append(back, apply);
            if (status) content.append(status);
        }
        section.append(content, footer);
        return section;
    }

    renderApplyStatus({ advanceAutomatically = false } = {}) {
        if (this.applyStatus === 'idle' || (advanceAutomatically && this.applyStatus === 'success')) return null;
        const status = element('div', null, {
            dataset: { miniApplyStatus: '' },
            role: this.applyStatus === 'error' ? 'alert' : 'status'
        });
        if (this.applyStatus === 'pending') {
            status.textContent = 'Aplicando asistencia revisada…';
        } else if (this.applyStatus === 'error') {
            status.textContent = `No se pudo aplicar: ${this.applyError?.message || 'Error desconocido'}`;
        } else {
            status.append(element('p',
                `${this.applyResult.appliedCount} aplicadas · ` +
                `${this.applyResult.keptCount} conservadas · ` +
                `${this.draft.rows.filter(row => row.excluded).length} ignoradas`
            ));
            if (this.connectedReview) {
                const remaining = this.connectedReviewRemainingDates();
                const next = remaining.length
                    ? actionButton(`Siguiente día (${remaining.length === 1 ? 'queda 1' : `quedan ${remaining.length}`})`, 'next-connected-day')
                    : actionButton('Completar importación', 'complete-connected-import');
                next.classList.add('mini-import-action-primary');
                next.addEventListener('click', () => (remaining.length
                    ? this.nextConnectedReviewDay()
                    : this.completeConnectedDayReview()));
                status.append(next);
            } else {
                const close = actionButton('Cerrar', 'close-result');
                close.addEventListener('click', () => this.close());
                status.append(close);
            }
        }
        return status;
    }

    renderReviewUnit(model, {quickSummary = false} = {}) {
        const container = element('section', null, {
            className: `mini-import-review-unit${model.confirmed ? ' is-confirmed' : ''}${quickSummary ? ' is-summary-quick-edit' : ''}`,
            dataset: { miniReviewUnit: model.id, ...(quickSummary ? {miniSummaryQuickEdit:'true'} : {}) }
        });
        const identity = element('div', null, {
            className: 'mini-import-identity-card mini-import-identity-source'
        });
        identity.append(element('strong', model.probableDuplicate
            ? `Apariciones en ${this.reviewSourceLabel()}` : this.reviewSourceLabel()));
        if (model.probableDuplicate) {
            identity.append(element(
                'small',
                'Se detectaron filas iguales. ' +
                'No se combinarán hasta que confirmes el empleado.'
            ));
        }
        model.occurrences.forEach(row => identity.append(element(
            'p', `${row.number} · ${row.name} · ${row.totalHours} h`
        )));
        const employeeSelect = element('select', null, {
            className: 'mini-employee-select-state',
            dataset: { miniEmployee: '' },
            hidden: true, tabIndex: -1, 'aria-hidden': 'true',
            'aria-label': 'Empleado SA'
        });
        const assignedEmployeeIds = this.assignedEmployeeIds(model);
        const candidates = model.employeeOptions.filter(employee =>
            !this.hideAssignedEmployees || !assignedEmployeeIds.has(employee.id) ||
            employee.id === model.employee?.id
        );
        employeeSelect.append(element('option', 'Selecciona un empleado', { value: '' }));
        candidates.forEach(employee => {
            employeeSelect.append(element('option', `${employee.number} · ${employee.name}`, {
                value: employee.id, selected: model.employee?.id === employee.id
            }));
        });
        // Multiple occurrences can be grouped as one decision; use the strongest
        // recommendation for each candidate, without merging distinct employees.
        const ranked = new Map();
        for (const row of model.occurrences) {
            for (const candidate of rankMiniAttendanceEmployeeSuggestions({
                rawNumber: row.number, rawName: row.name, employees: candidates, limit: 3
            })) {
                const prior = ranked.get(candidate.employee.id);
                if (!prior || candidate.score > prior.score) ranked.set(candidate.employee.id, candidate);
            }
        }
        const suggestions = [...ranked.values()].sort((a, b) => b.score - a.score || b.nameScore - a.nameScore).slice(0, 3);
        const employeePicker = this.buildEmployeePicker({
            empSelect: employeeSelect, candidates, suggestions,
            key: `review-${model.id}`, placeholder: 'Selecciona un empleado', guided: false
        });
        const employeeTrigger = employeePicker.querySelector('[data-mini-employee-trigger]');
        const assignedFilter = element('label', null, {
            className: 'mini-import-assigned-filter'
        });
        assignedFilter.append(
            element('input', null, {
                type: 'checkbox',
                checked: this.hideAssignedEmployees,
                dataset: { miniHideAssigned: '' }
            }),
            document.createTextNode(' Ocultar empleados ya asignados')
        );
        assignedFilter.querySelector('input').addEventListener('change', event => {
            this.hideAssignedEmployees = event.currentTarget.checked;
            this.render();
        });
        const localPosition = element('small', '', {
            dataset: { miniLocalPosition: '' }
        });
        const localHours = element(
            'p',
            `${model.allocation.normalHours + model.allocation.overtimeHours} h importadas`
        );
        const localIdentity = element('div', null, {
            className: 'mini-import-identity-card mini-import-identity-local'
        });
        localIdentity.append(
            element('strong', 'SA'),
            employeePicker,
            assignedFilter,
            localHours,
            localPosition
        );
        const identityMap = element('div', null, {
            className: 'mini-import-identity-map',
            dataset: { miniIdentityMap: '' }
        });
        identityMap.append(
            identity,
            element('span', '→', {
                className: 'mini-import-identity-arrow',
                'aria-hidden': 'true'
            }),
            localIdentity
        );
        const buildHourControl = (labelText, input, kind, positionName) => {
            const controls = element('div', null, {
                className: 'mini-import-hour-stepper',
                dataset: { miniHourStepper: kind }
            });
            const decrease = element('button', '−', {
                type: 'button',
                className: 'mini-import-hour-step',
                dataset: { miniHourAdjust: '-0.25' },
                'aria-label': `Restar 15 minutos a ${labelText.toLowerCase()} de ${positionName}`
            });
            const increase = element('button', '+', {
                type: 'button',
                className: 'mini-import-hour-step',
                dataset: { miniHourAdjust: '0.25' },
                'aria-label': `Agregar 15 minutos a ${labelText.toLowerCase()} de ${positionName}`
            });
            for (const button of [decrease, increase]) {
                button.addEventListener('click', () => {
                    const next = Math.min(24, Math.max(0,
                        Number(input.value || 0) + Number(button.dataset.miniHourAdjust)));
                    input.value = String(Math.round(next * 100) / 100);
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                });
            }
            controls.append(decrease, input, increase);
            const field = element('div', null, { className: 'mini-import-hour-field' });
            field.append(element('span', labelText), controls);
            return field;
        };
        const positionChoices = element('fieldset', null, {
            className: 'mini-import-position-allocation-field',
            dataset: { miniTargetPosition: '' },
            hidden: model.targetPositionOptions.length === 0
        });
        positionChoices.append(element('legend', 'Horas por cargo desempeñado'));
        positionChoices.append(element(
            'p',
            'Activa uno o más cargos y asigna sus horas normales y extra.',
            { className: 'mini-import-help' }
        ));
        const positionSegments = element('div', null, {
            className: 'mini-import-position-allocation-list',
            dataset: { miniPositionAllocationList: '' }
        });
        let syncCompletion = () => {};
        let editedAllocation = Boolean(model.decision?.manualBase);
        let editedSinceRender = false;
        const selectedBase = () => container.querySelector('[data-mini-attendance-source]:checked')?.value ||
            (model.existingBreakdown.length ? (model.decision?.manualBase || model.decision?.action || 'keep_existing') : 'use_imported');
        const saBase = model.existingBreakdown.map(part => ({
            positionId: part.positionId, normalHours: part.hours, overtimeHours: part.overtimeHours
        }));
        const sumAllocation = parts => parts.reduce((sum, part) => ({
            normalHours: sum.normalHours + Number(part.normalHours || 0),
            overtimeHours: sum.overtimeHours + Number(part.overtimeHours || 0)
        }), {normalHours: 0, overtimeHours: 0});
        const sameAmount = (a,b) => Math.abs(a-b) < 0.005;
        const duplicateChoiceKey = this.reviewItemKey(model);
        const duplicateHourTotals = [...new Set(model.occurrences
            .map(occurrence => Number(occurrence.totalHours))
            .filter(Number.isFinite))];
        const allocationForMiniTotal = totalHours => this.draft.allocationMode === 'all_normal'
            ? { normalHours: totalHours, overtimeHours: 0 }
            : {
                normalHours: Math.min(totalHours, this.draft.regularLimit),
                overtimeHours: Math.max(0, totalHours - this.draft.regularLimit)
            };
        const rememberedDuplicateTotal = this.duplicateHourChoices.get(duplicateChoiceKey);
        let selectedMiniBaseAllocation = Number.isFinite(rememberedDuplicateTotal)
            ? allocationForMiniTotal(rememberedDuplicateTotal)
            : null;
        const renderPositionSegments = (employeeId, preferredAllocations = []) => {
            const employee = this.employees.find(candidate => candidate.id === employeeId);
            const positionIds = Array.isArray(employee?.positions) ? employee.positions : [];
            const options = positionIds
                .map(positionId => this.positions.find(position => position.id === positionId))
                .filter(Boolean);
            const allocationByPosition = new Map(
                preferredAllocations.map(allocation => [allocation.positionId, allocation])
            );
            positionSegments.replaceChildren();
            options.forEach((position, index) => {
                const id = `mini-position-${this.controlId}-${model.id}-${position.id}`;
                const saved = allocationByPosition.get(position.id);
                const defaultSingle = !allocationByPosition.size && options.length === 1;
                const defaultFromMiniBase = !allocationByPosition.size &&
                    selectedMiniBaseAllocation && index === 0;
                const normalValue = saved?.normalHours ??
                    (defaultFromMiniBase
                        ? selectedMiniBaseAllocation.normalHours
                        : defaultSingle ? model.allocation.normalHours : 0);
                const overtimeValue = saved?.overtimeHours ??
                    (defaultFromMiniBase
                        ? selectedMiniBaseAllocation.overtimeHours
                        : defaultSingle ? model.allocation.overtimeHours : 0);
                const toggle = element('input', null, {
                    id,
                    type: 'checkbox',
                    value: position.id,
                    checked: Boolean(saved) || defaultSingle || Boolean(defaultFromMiniBase),
                    dataset: { miniTargetPositionOption: '' }
                });
                const label = element('label', null, {
                    htmlFor: id,
                    className: 'mini-import-position-toggle'
                });
                label.append(toggle, element('span', position.name));
                const normal = element('input', null, {
                    type: 'number',
                    min: 0,
                    max: 24,
                    step: 0.25,
                    value: normalValue,
                    dataset: { miniPositionNormal: '' },
                    'aria-label': `Horas normales de ${position.name}`
                });
                const overtime = element('input', null, {
                    type: 'number',
                    min: 0,
                    max: 24,
                    step: 0.25,
                    value: overtimeValue,
                    dataset: { miniPositionOvertime: '' },
                    'aria-label': `Horas extra de ${position.name}`
                });
                const allocationRow = element('div', null, {
                    className: 'mini-import-position-allocation',
                    dataset: { miniPositionAllocation: position.id }
                });
                allocationRow.append(
                    label,
                    buildHourControl('Normales', normal, 'normal', position.name),
                    buildHourControl('Extra', overtime, 'overtime', position.name)
                );
                toggle.addEventListener('change', () => {
                    if (!toggle.checked) {
                        normal.value = '0';
                        overtime.value = '0';
                    } else {
                        const totalAssigned = this.readPositionAllocations(container)
                            .reduce((total, allocation) =>
                                total + allocation.normalHours + allocation.overtimeHours, 0);
                        if (totalAssigned === 0) {
                            const base = selectedBase() === 'keep_existing' ? sumAllocation(saBase) :
                                selectedMiniBaseAllocation || model.allocation;
                            normal.value = String(base.normalHours);
                            overtime.value = String(base.overtimeHours);
                        }
                    }
                    editedAllocation = true;
                    editedSinceRender = true;
                    syncCompletion();
                });
                [normal, overtime].forEach(input => input.addEventListener('input', () => {
                    if (Number(input.value) > 0) toggle.checked = true;
                    editedAllocation = true;
                    editedSinceRender = true;
                    syncCompletion();
                }));
                positionSegments.append(allocationRow);
            });
            positionChoices.hidden = options.length === 0;
            localPosition.textContent = options.length
                ? 'Distribución pendiente'
                : 'Sin cargo disponible';
            syncCompletion();
        };
        renderPositionSegments(model.employee?.id,
            model.decision?.manualBase ? model.positionAllocations :
                selectedBase() === 'keep_existing' ? saBase : model.positionAllocations);
        employeeSelect.addEventListener('change', () => {
            const chosen = employeeSelect.value;
            // Changing the destination identity must refresh the comparison before
            // asking for a decision. Do not reuse the old employee's SA hours.
            if (this.connectedReview?.consolidation.fromRevisionesExcel && chosen && chosen !== model.employee?.id) {
                for (const index of model.sourceIndexes) {
                    this.draft = reviewMiniAttendanceDraftRow(this.draft,index,{employeeId:chosen,approved:false});
                }
                this.resetApplyState();
                this.rebuildConflictPlan();
                this.render();
                this.host?.querySelector('[data-mini-review-unit] [data-mini-employee-trigger]')?.focus({preventScroll:true});
                return;
            }
            renderPositionSegments(chosen, []);
        });
        positionChoices.append(positionSegments);

        const duplicateHoursChoice = element('fieldset', null, {
            className: 'mini-import-duplicate-hours',
            dataset: { miniDuplicateHours: '' },
            hidden: duplicateHourTotals.length < 2 ||
                (model.existingBreakdown.length > 0 &&
                    model.decision?.action !== 'use_imported')
        });
        duplicateHoursChoice.append(
            element('legend', 'Mini envió horas diferentes'),
            element(
                'p',
                'Elige una cifra como base. Después puedes ajustar las horas por cargo.',
                { className: 'mini-import-help' }
            )
        );
        const duplicateHourSegments = element('div', null, {
            className: 'mini-import-segmented',
            role: 'radiogroup',
            'aria-label': 'Horas de Mini que se usarán como base'
        });
        duplicateHourTotals.forEach(totalHours => {
            const id = `mini-duplicate-hours-${this.controlId}-${model.id}-${totalHours}`;
            const input = element('input', null, {
                id,
                type: 'radio',
                name: `mini-duplicate-hours-${this.controlId}-${model.id}`,
                value: totalHours,
                checked: rememberedDuplicateTotal === totalHours,
                dataset: { miniDuplicateHourChoice: '' }
            });
            const label = element('label', null, { htmlFor: id });
            label.append(input, element('span', `Usar ${totalHours} h`));
            input.addEventListener('change', () => {
                if (!input.checked) return;
                this.duplicateHourChoices.set(duplicateChoiceKey, totalHours);
                selectedMiniBaseAllocation = allocationForMiniTotal(totalHours);
                editedAllocation = false;
                editedSinceRender = true;
                renderPositionSegments(employeeSelect.value, []);
            });
            duplicateHourSegments.append(label);
        });
        duplicateHoursChoice.append(duplicateHourSegments);

        const decisionField = element('fieldset', null, {
            className: 'mini-import-segmented-field mini-import-source-choice',
            dataset: { miniAttendanceDecision: '' },
            hidden: model.existingBreakdown.length === 0
        });
        decisionField.append(element('legend', 'Usar asistencia de'));
        const decisionSegments = element('div', null, {
            className: 'mini-import-segmented',
            role: 'radiogroup',
            'aria-label': 'Origen de la asistencia'
        });
        [
            ['use_imported', model.sourceBlank ? 'Registrar ausencia (0 h)' : quickSummary ? `${this.reviewSourceLabel()} ${model.allocation.normalHours + model.allocation.overtimeHours} h` : this.reviewSourceLabel()],
            ['keep_existing', quickSummary ? `SA ${saBase.reduce((sum, part) => sum + part.normalHours + part.overtimeHours, 0)} h` : 'SA']
        ].forEach(([value, labelText]) => {
            const id = `mini-source-${this.controlId}-${model.id}-${value}`;
            const label = element('label', null, { htmlFor: id });
            label.append(
                element('input', null, {
                    id,
                    type: 'radio',
                    name: `mini-source-${this.controlId}-${model.id}`,
                    value,
                    checked: !(this.connectedReview?.consolidation.fromRevisionesExcel &&
                        model.allocation.normalHours + model.allocation.overtimeHours === 0 &&
                        model.existingBreakdown.length > 0 && !model.decision?.acknowledged &&
                        !model.decision?.manualBase) &&
                        (model.decision?.manualBase || model.decision?.action || 'keep_existing') === value,
                    dataset: { miniAttendanceSource: '' }
                }),
                element('span', labelText)
            );
            decisionSegments.append(label);
        });
        decisionField.append(decisionSegments);
        const importedTotalHours = model.allocation.normalHours + model.allocation.overtimeHours;
        const imported = element('div', null, {
            className: 'mini-import-source-record mini-import-source-record-mini',
            dataset: { miniImportedBreakdown: '' },
            hidden: model.existingBreakdown.length === 0
        });
        const importedHeader = element('div', null, { className: 'mini-import-card-header' });
        importedHeader.append(
            element('strong', `Horas de ${this.reviewSourceLabel()} (${this.reviewSourceLabel() === 'Mini' ? 'Reporte' : 'Excel'})`),
            element('span', '', { className: 'mini-import-card-indicator' })
        );
        imported.append(
            importedHeader,
            element('div', model.sourceBlank ? '— Sin marca' : `${importedTotalHours.toFixed(2)} h`, { className: 'mini-import-card-metric' }),
            element(
                'p',
                model.sourceBlank ? 'El Excel no contiene asistencia para esta fecha. Puede ser un día sin marca o una revisión pendiente; elegir ausencia reemplaza las horas de SA por 0.' : duplicateHourTotals.length > 1
                    ? `Valores detectados: ${duplicateHourTotals.map(total => `${total} h`).join(' · ')}`
                    : `Total: ${model.allocation.normalHours} normales · ${model.allocation.overtimeHours} extra`
            )
        );

        const existingTotalHours = model.existingBreakdown.reduce((total, part) =>
            total + (part.hours || 0) + (part.overtimeHours || 0), 0);
        const existing = element('div', null, {
            className: 'mini-import-source-record mini-import-source-record-sa',
            dataset: { miniExistingBreakdown: '' },
            hidden: model.existingBreakdown.length === 0
        });
        const existingHeader = element('div', null, { className: 'mini-import-card-header' });
        existingHeader.append(
            element('strong', 'Registro actual en SA'),
            element('span', '', { className: 'mini-import-card-indicator' })
        );
        existing.append(
            existingHeader,
            element('div', `${existingTotalHours.toFixed(2)} h`, { className: 'mini-import-card-metric' })
        );
        model.existingBreakdown.forEach(part => existing.append(element('p',
            `${part.position?.name || part.positionId || 'Sin cargo registrado'}: ${part.hours} normales · ` +
            `${part.overtimeHours} extra`
        )));

        const recordComparison = element('div', null, {
            className: 'mini-import-record-comparison',
            dataset: { miniRecordComparison: '' },
            hidden: model.existingBreakdown.length === 0
        });
        recordComparison.append(imported, existing);

        const syncDecisionCards = () => {
            const currentSource = decisionSegments
                .querySelector('[data-mini-attendance-source]:checked')?.value;
            imported.classList.toggle('is-selected', currentSource === 'use_imported');
            existing.classList.toggle('is-selected', currentSource === 'keep_existing');
        };

        imported.addEventListener('click', () => {
            const radio = decisionSegments.querySelector('[data-mini-attendance-source][value="use_imported"]');
            if (radio && !radio.checked) {
                radio.checked = true;
                radio.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });

        existing.addEventListener('click', () => {
            const radio = decisionSegments.querySelector('[data-mini-attendance-source][value="keep_existing"]');
            if (radio && !radio.checked) {
                radio.checked = true;
                radio.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });

        syncDecisionCards();

        const collapse = element('p',
            'Al aceptar Mini se reemplazará la distribución actual por las horas indicadas.', {
            className: 'mini-import-warning',
            dataset: { miniCollapseWarning: '' },
            hidden: model.existingBreakdown.length < 2 || model.decision?.action !== 'use_imported'
        });
        let renderedBase = model.decision?.manualBase || model.decision?.action || 'keep_existing';
        const changeSourceBase = () => {
            const nextBase = decisionSegments.querySelector('[data-mini-attendance-source]:checked')?.value;
            if (!nextBase || nextBase === renderedBase) { syncDecisionCards(); syncCompletion(); return; }
            renderedBase = nextBase;
            const modalBody = container.closest('.modal-body');
            const overlay = container.closest('[data-modal-overlay]');
            const previousScrollTop = modalBody?.scrollTop;
            const useMini = decisionSegments
                .querySelector('[data-mini-attendance-source]:checked')?.value === 'use_imported';
            duplicateHoursChoice.hidden = duplicateHourTotals.length < 2 || !useMini;
            collapse.hidden = model.existingBreakdown.length < 2 || !useMini;
            if (overlay) overlay.scrollTop = 0;
            if (modalBody && Number.isFinite(previousScrollTop)) {
                modalBody.scrollTop = previousScrollTop;
            }
            editedAllocation = false;
            editedSinceRender = true;
            renderPositionSegments(employeeSelect.value, useMini ? [] : saBase);
            syncDecisionCards();
            syncCompletion();
        };
        decisionSegments.addEventListener('change', changeSourceBase);
        decisionSegments.addEventListener('click', event => {
            if (event.target.matches?.('[data-mini-attendance-source]')) changeSourceBase();
        });
        const excelReview = this.connectedReview?.consolidation.fromRevisionesExcel;
        const excelSources = excelReview ? this.revisionesSourceItems(model) : [];
        const excelSource = excelSources[0];
        const excelCanRemember = excelSource && this.revisionesAliasScope(this.connectedReview.consolidation, excelSource.saEmployeeId) &&
            model.employee?.id && (model.employee.id !== excelSource.saEmployeeId ||
                this.connectedReview.identityOverrides.has(excelSource.saEmployeeId));
        const remember = element('label', null, {
            className: 'mini-import-remember mini-import-switch',
            hidden: excelReview ? !excelCanRemember || !this.aliasStore :
                !(model.canRememberMatch || model.rememberedMatch) || !this.aliasStore || !this.aliasScope
        });
        remember.append(
            element('input', null, {
                type: 'checkbox',
                checked: true,
                dataset: { miniRememberMatch: '' }
            }),
            element('span', '', { className: 'mini-import-switch-track', 'aria-hidden': 'true' }),
            element('strong', excelReview ? 'Recordar en memoria de Excel' : 'Recordar en memoria de WhatsApp')
        );
        if (excelReview && excelSource && !model.confirmed && (model.employee?.id !== excelSource.saEmployeeId ||
            this.connectedReview.identityOverrides.has(excelSource.saEmployeeId))) {
            localIdentity.append(element('small',
                'Al guardar, la asociación se reutilizará en otros días y, si está activada la memoria de Excel, en próximos archivos de las mismas obras. Las horas se revisan por separado.',
                {className:'mini-import-help'}));
        }
        const remembered = element('p', this.draft?.origin === 'connected'
            ? (this.reviewSourceLabel() === 'Revisiones' ? (excelSource && this.connectedReview.identityOverrides.has(excelSource.saEmployeeId)
                ? 'Asociación recordada para esta ficha (memoria de Excel).' : 'Vinculado por el ID del empleado en Revisiones.') : 'Vinculado al consolidar los Minis.')
            : 'Coincidencia recordada en este dispositivo.', {
            className: 'mini-import-remembered',
            hidden: !model.rememberedMatch,
            dataset: { miniRememberedMatch: '' }
        });
        const completionHint = element('p', model.nextAction, {
            className: model.needsAttention ? 'mini-import-next-action attention'
                : 'mini-import-next-action',
            dataset: { miniNextAction: '', miniCompletionHint: '' }
        });
        const requiresIdentityConfirmation =
            ['identity', 'duplicate'].includes(model.issue);
        const confirmLabel = model.confirmed
            ? 'Confirmado'
            : requiresIdentityConfirmation
                ? 'Confirmar coincidencia'
                : 'Guardar selección';
        const confirm = actionButton(confirmLabel, 'confirm-unit', model.confirmed);
        confirm.classList.add('mini-import-action-primary');
        confirm.addEventListener('click', () => this.confirmReviewUnit(model, container));
        const ignore = actionButton('Ignorar en esta importación', 'ignore-unit', false);
        ignore.classList.add('mini-import-action-secondary');
        ignore.addEventListener('click', () => this.requestIgnoreReviewUnit(model));
        const choiceControls = element('div', null, {
            className: 'mini-import-review-choices'
        });
        if (model.foreignWorksite) {
            choiceControls.append(element('p', 'Elige una ficha independiente, deja esta jornada pendiente o confirma una excepción individual de obra.', {className:'mini-import-help'}));
            const foreign = this.getRevisionesForeignRows().find(row => row.key === model.id);
            if (foreign?.sourceProjectId && model.sourceIndexes.length === 1 && isMiniAttendanceEmployeeEligible(model.employee)) {
                const force = actionButton('Forzar en esta obra', 'force-revisiones-individual');
                force.classList.add('mini-import-action-secondary');
                force.addEventListener('click', () => this.requestForceRevisionesRow(foreign, this.connectedReviewDate()));
                choiceControls.append(force);
            }
        } else {
            choiceControls.append(decisionField, duplicateHoursChoice, recordComparison, positionChoices);
        }
        const manualNotice = element('p', '', {
            className: 'mini-import-manual-hours-notice', role: 'status',
            dataset: {miniManualHoursNotice: ''}, hidden: true
        });
        positionChoices.append(manualNotice);
        const reviewControls = element('div', null, {
            className: 'mini-import-review-controls'
        });
        reviewControls.append(choiceControls);
        const actions = element('div', null, {
            className: 'mini-import-unit-actions'
        });
        if (quickSummary) {
            const cancel = actionButton('Cancelar', 'cancel-summary-hours');
            cancel.classList.add('mini-import-action-secondary');
            cancel.addEventListener('click', () => this.finishSummaryQuickEdit(this.reviewItemKey(model)));
            actions.append(cancel, confirm);
        } else actions.append(confirm, ignore);
        if (!quickSummary && this.connectedReview?.consolidation.fromRevisionesExcel && !model.confirmed) {
            const defer = actionButton('Dejar pendiente', 'excel-defer-row');
            defer.classList.add('mini-import-action-secondary');
            defer.addEventListener('click', () => this.deferRevisionesUnit(model));
            actions.append(defer);
        }
        const textGroup = model.confirmed ? null : this.getTextProfileGroup(model);
        if (textGroup) {
            const count = textGroup.proposal.employees.length;
            const createFromText = actionButton(
                count > 1 ? `Crear o vincular empleado (${count} sin coincidencia)` : 'Crear o vincular empleado',
                'create-from-text'
            );
            createFromText.classList.add('mini-import-action-secondary');
            createFromText.addEventListener('click', () => this.openEmployeeIntakeFromText(model));
            actions.append(createFromText);
        }

        if (model.isInactive) {
            const inactiveBanner = element('div', null, {
                className: 'mini-import-inactive-banner',
                dataset: { miniInactiveBanner: '' },
                style: 'margin: 12px 0; padding: 12px 16px; background: #fffbeb; border: 1px solid #fef3c7; border-left: 4px solid #f59e0b; border-radius: 6px;'
            });
            inactiveBanner.append(
                element('strong', 'Empleado inactivo en SA', { style: 'display: block; color: #92400e; font-size: 0.95rem; margin-bottom: 4px;' }),
                element('p', 'Este empleado coincide de forma inequívoca con un registro inactivo en SA. Elige cómo deseas resolverlo:', { style: 'margin: 0; color: #78350f; font-size: 0.85rem;' })
            );
            const reactivateBtn = actionButton('Reactivar y aplicar asistencia', 'reactivate-apply');
            reactivateBtn.classList.add('mini-import-action-primary');
            reactivateBtn.addEventListener('click', () => this.handleReactivateAndApply(model, container));

            const ignoreInactiveBtn = actionButton('Ignorar esta asistencia', 'ignore-inactive');
            ignoreInactiveBtn.classList.add('mini-import-action-secondary');
            ignoreInactiveBtn.addEventListener('click', () => this.requestIgnoreReviewUnit(model));

            const postponeBtn = actionButton('Resolver después', 'postpone-inactive');
            postponeBtn.classList.add('mini-import-action-secondary');
            postponeBtn.addEventListener('click', () => {
                if (this.individualReviewMode === 'single') {
                    this.showAutomaticReview();
                    return;
                }
                this.setReviewPage(this.reviewPageIndex + 1);
            });

            if (this.isCrossProjectRevisiones()) {
                inactiveBanner.append(element('p', 'Si necesitas reactivar a esta persona, hazlo desde Personal antes de volver a importar.'));
                actions.replaceChildren(ignoreInactiveBtn, postponeBtn);
            } else actions.replaceChildren(reactivateBtn, ignoreInactiveBtn, postponeBtn);
            container.prepend(inactiveBanner);
        }

        const forced = this.conflictPlan?.rows.find(row => row.key === model.id)?.forcedWorksite;
        if (forced) container.append(element('p', `Excepción de obra confirmada: ${forced.fromProjectId} → ${forced.toProjectId}. Solo se guardará al aplicar el resumen, con una nota de auditoría.`, {className:'mini-import-warning',role:'status'}));
        if (quickSummary) container.append(element('h4', `Editar horas · ${model.employee.number} · ${model.employee.name}`, {className:'mini-import-quick-edit-heading'}));
        container.append(
            identityMap,
            reviewControls,
            collapse,
            remember,
            remembered,
            completionHint,
            actions
        );
        syncCompletion = () => {
            const allocations = this.readPositionAllocations(container);
            const entered = sumAllocation(allocations);
            const base = selectedBase();
            const baseAllocation = base === 'keep_existing' ? sumAllocation(saBase) :
                selectedMiniBaseAllocation || model.allocation;
            const baseTotal = baseAllocation.normalHours + baseAllocation.overtimeHours;
            const enteredTotal = entered.normalHours + entered.overtimeHours;
            const sameParts = allocations.length === saBase.length && allocations.every(part =>
                saBase.some(original => original.positionId === part.positionId &&
                    sameAmount(original.normalHours,part.normalHours) &&
                    sameAmount(original.overtimeHours,part.overtimeHours)));
            const manual = editedAllocation && (base === 'keep_existing' ? !sameParts :
                !sameAmount(entered.normalHours,baseAllocation.normalHours) ||
                !sameAmount(entered.overtimeHours,baseAllocation.overtimeHours));
            container.dataset.miniManualAdjustment = String(manual);
            const validation = this.reviewUnitValidation(model, container);
            confirm.disabled = (model.confirmed && !editedSinceRender) || !validation.complete;
            confirm.textContent = quickSummary ? 'Guardar horas' : model.confirmed && !editedSinceRender ? 'Confirmado' : manual ? 'Guardar ajuste manual' : requiresIdentityConfirmation ? 'Confirmar coincidencia' : 'Guardar selección';
            if (model.confirmed) {
                const section = container.closest('[data-mini-individual-review]');
                for (const button of section?.querySelectorAll('[data-mini-action="next-unit"],[data-mini-action="show-summary"]') || []) {
                    button.disabled = editedSinceRender;
                }
            }
            const saTotal = base === 'keep_existing' && !manual ? baseTotal : enteredTotal;
            const delta = Math.round((enteredTotal - baseTotal)*100)/100;
            manualNotice.hidden = !manual;
            manualNotice.textContent = manual
                ? `Ajuste manual: se aplicarán ${enteredTotal} h (${entered.normalHours} normales + ${entered.overtimeHours} extra). ` +
                    (delta > 0 ? `Advertencia: supera las horas seleccionadas en ${delta} h.` :
                        delta < 0 ? `Advertencia: reduce las horas seleccionadas en ${-delta} h.` : 'Se modificará el reparto de horas por cargo.') +
                    (this.connectedReview?.consolidation.sumRevisionesOvertime === true && entered.overtimeHours > 0
                        ? ' El desglose manual prevalece sobre la suma automática de extras.' : '')
                : '';
            const miniTotal = selectedMiniBaseAllocation
                ? selectedMiniBaseAllocation.normalHours +
                    selectedMiniBaseAllocation.overtimeHours
                : model.allocation.normalHours + model.allocation.overtimeHours;
            const difference = Math.round((saTotal - miniTotal) * 100) / 100;
            localHours.textContent = model.foreignWorksite
                ? `Revisiones: ${miniTotal} h · Registro de otra obra (no comparable)`
                : duplicateHourTotals.length > 1 && !selectedMiniBaseAllocation
                ? `Mini: ${duplicateHourTotals.join(' / ')} h · SA: ${saTotal} h · ` +
                    'Elige una base'
                : this.connectedReview?.consolidation.fromRevisionesExcel
                    ? `Revisiones: ${miniTotal} h · SA actual: ${existingTotalHours} h · ` +
                        `Diferencia: ${Math.round((existingTotalHours-miniTotal)*100)/100} h · SA aplicará: ${saTotal} h`
                    : `${this.reviewSourceLabel()}: ${miniTotal} h · SA: ${saTotal} h · ` +
                        `Diferencia: ${difference > 0 ? '+' : ''}${difference} h`;
            localHours.dataset.miniHoursComparison = '';
            const activeNames = allocations.map(allocation =>
                this.positionName(allocation.positionId)
            );
            localPosition.textContent = activeNames.length
                ? activeNames.join(' · ')
                : 'Selecciona al menos un cargo';
            const employeeInvalid = !validation.employeeValid ||
                validation.employeeNeedsConfirmation;
            localIdentity.classList.toggle('mini-import-invalid', employeeInvalid);
            employeeSelect.setAttribute('aria-invalid', String(employeeInvalid));
            employeeTrigger.setAttribute('aria-invalid', String(employeeInvalid));
            positionChoices.classList.toggle(
                'mini-import-invalid',
                !validation.allocationValid
            );
            decisionField.classList.toggle(
                'mini-import-invalid',
                !validation.decisionValid
            );
            duplicateHoursChoice.classList.toggle(
                'mini-import-invalid',
                !validation.duplicateHoursValid
            );
            if (model.confirmed && !editedSinceRender) {
                completionHint.textContent = quickSummary
                    ? 'Modifica las horas y guarda para actualizar el resumen. SA no cambia hasta aplicar.'
                    : 'Asistencia confirmada. Puedes continuar con el siguiente paso.';
                completionHint.classList.remove('attention');
                return;
            }
            const missing = [];
            if (!validation.employeeValid) missing.push('seleccionar el empleado');
            else if (validation.employeeNeedsConfirmation) {
                missing.push('confirmar la coincidencia con el botón de abajo');
            }
            if (!validation.allocationValid) missing.push('asignar horas y cargo');
            if (!validation.decisionValid) missing.push('elegir SA o Mini');
            if (!validation.duplicateHoursValid) {
                missing.push('elegir una de las horas enviadas por Mini');
            }
            const nextActionText = missing.length
                ? `Falta: ${missing.join('; ')}.`
                : manual ? 'Guarda el ajuste manual para incluirlo en el resumen.' : model.nextAction;
            completionHint.textContent = model.foreignWorksite
                ? 'Esta ficha y fecha pertenecen a otra obra. Selecciona la ficha correcta de esta obra o deja la jornada pendiente.'
                : model.normalizationReviewReason
                ? `Mismo total, pero no se pudo normalizar automáticamente: ${model.normalizationReviewReason} ${nextActionText}`
                : nextActionText;
            completionHint.classList.toggle(
                'attention',
                missing.length > 0 || model.needsAttention
            );
        };
        syncCompletion();
        return container;
    }
}

export default MiniAttendanceImportModal;
