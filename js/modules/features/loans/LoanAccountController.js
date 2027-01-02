import { assertVoiceFormContext, hasVoiceSource, validVoiceDate } from '../voice/VoiceActionDrafts.js';
import { getLoanNumbers } from './LoanAccount.js';
import { loanDataKey } from './LoanDataKey.js';
import { clearLoansEmployee } from './LoansSelection.js';
/**
 * 🧾 LoanAccountController — acciones de la ficha «cuenta de préstamos».
 *
 * Estado de la vista en state.loansLedger.account:
 *   { tab, open: {loanId: bool}, showVoid, ask, fixWhy, modal }
 * modal = { type: 'pay'|'refi'|'loan'|'edit'|'close'|'agree', ...borrador }
 *
 * Cada acción llama a LoanAccount.js, guarda con saveApplicationData() y
 * vuelve a dibujar. Los botones usan data-app-fn="la*" (window.la*).
 */

import { state, stateManager } from '../../core/AppState.js';
import { render } from '../../core/RenderManager.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { getDateKey } from '../../utils/DateUtils.js';
import { escapeHTML } from '../../utils/Sanitize.js';
import { html } from '../../utils/SafeHtml.js';
import { entityInScope, peekEntityScope } from '../projects/ProjectContext.js';
import { captureEntityProjectScope } from '../projects/EntityProjectScope.js';
import { createLoan, validateLoanInput, LOAN_STATUS, INSTALLMENT_MODE, VALIDATION, round2 } from './LoansService.js';
import { findSimilarExistingLoan } from './LoanDuplicateDetector.js';
import {
    VOID_MODE, REFINANCE_REASON, AGREEMENT_INTEREST, AGREEMENT_NEW_LOANS,
    getAccountSummary, getLoanDueDate, recordAccountPayment, recordDirectPayment, refinanceAccount,
    voidAccountMovement, editLoan, undoLoanEdit, closeLoanWithReason, undoLoanClosure,
    saveLoanAgreement, cancelLoanAgreement, getActiveLoanAgreement, suggestedAgreementMinimum
} from './LoanAccount.js';
import { getAccountPayPeriods, closedPeriodEnds, renderAccountModal } from './LoanAccountView.js';
import { undoConsolidation, restoreConsolidation, findConsolidations, consolidationUndoOrder } from './LoanConsolidationUndo.js';
import { nextLoanNumber, planLoanBackfill, applyLoanBackfill, resolvePaymentReview } from './LoanDataBackfill.js';
import { getActivePayrollSettings } from '../payroll/ActivePayrollSettings.js';
import { nextPayPeriod, followingPayPeriod } from './LoanPayPeriods.js';
import { registerLoanExportGlobals } from './LoanExportPanel.js';
import { registerConsolidationReviewGlobals } from './LoanConsolidationReviewPanel.js';
import { readLoanUiMemory, saveLoanUiMemory } from './LoanUiMemory.js';

let voicePaymentContext = null;
let lastFocusedBeforeModal = null;
let modalKeyHandlerBound = false;
const CLASSIC_KEY = 'loans-account-view';

function focusableInside(container) {
    if (!container?.querySelectorAll) return [];
    return [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.offsetParent !== null || el === document.activeElement);
}

function focusModalSoon() {
    if (typeof document === 'undefined') return;
    const run = () => {
        const dialog = document.querySelector('.la-ov .la-md');
        if (!dialog) return;
        const first = focusableInside(dialog)[0] || dialog;
        if (first && typeof first.focus === 'function') first.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
}

function restoreFocusSoon() {
    const target = lastFocusedBeforeModal;
    lastFocusedBeforeModal = null;
    if (!target || typeof target.focus !== 'function') return;
    const run = () => {
        if (target.isConnected !== false) target.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
}

function handleModalKeydown(event) {
    if (typeof document === 'undefined') return;
    if (event.defaultPrevented || document.querySelector('[data-modal-overlay]:not([data-modal-closing])')) return;
    if (event.key === 'Escape') {
        if (ui().modal) {
            event.preventDefault();
            laClose();
            return;
        }
        const picker = document.querySelector('[data-ui-click="closeLoansEmployeePicker"]');
        if (picker && typeof window !== 'undefined' && typeof window.closeLoansEmployeePicker === 'function') {
            event.preventDefault();
            window.closeLoansEmployeePicker();
        }
        return;
    }
    if (event.key !== 'Tab') return;
    const dialog = document.querySelector('.la-ov .la-md') || document.querySelector('[data-ui-click="closeLoansEmployeePicker"] [role="dialog"], [data-ui-click="closeLoansEmployeePicker"]');
    if (!dialog) return;
    const items = focusableInside(dialog);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
    }
}

function ensureModalKeyHandler() {
    if (modalKeyHandlerBound || typeof document === 'undefined') return;
    document.addEventListener('keydown', handleModalKeydown);
    modalKeyHandlerBound = true;
}

/** ¿Usar la ficha nueva? Se puede volver a la anterior por dispositivo. */
export function useAccountView() {
    try { return globalThis.localStorage?.getItem(CLASSIC_KEY) !== 'classic'; } catch (_) { return true; }
}

export function laUseClassicView(flag) {
    try {
        if (Number(flag) === 1 || flag === true) globalThis.localStorage?.setItem(CLASSIC_KEY, 'classic');
        else globalThis.localStorage?.removeItem(CLASSIC_KEY);
    } catch (_) { /* sin almacenamiento: queda la vista por defecto */ }
    render();
}

function ui() {
    if (!state.loansLedger) return {};
    if (!state.loansLedger.account) {
        stateManager.batchSetState(() => {
            state.loansLedger.account = { tab: 'loans', open: {}, showVoid: false, ask: null, fixWhy: '', modal: null };
        });
    }
    return state.loansLedger.account;
}

function update(fn, { redraw = true } = {}) {
    const view = ui();
    stateManager.batchSetState(() => fn(view));
    if (redraw) render();
}

function selectedEmployee() {
    const id = state.loansLedger?.selectedEmployeeId;
    if (!id) return null;
    const emp = (state.employees || []).find(e => String(e.id) === String(id));
    return emp && entityInScope(emp, peekEntityScope()) ? emp : null;
}

function announceLiveError(msg) {
    if (typeof document === 'undefined' || !document.body) return;
    let region = document.getElementById('la-live-region');
    if (!region) {
        region = document.createElement('div');
        region.id = 'la-live-region';
        region.className = 'la-sr-only';
        region.setAttribute('role', 'alert');
        region.setAttribute('aria-live', 'assertive');
        region.setAttribute('aria-atomic', 'true');
        document.body.appendChild(region);
    }
    region.textContent = String(msg || '');
}

export function notifyError(msg) {
    announceLiveError(msg);
    if (typeof window !== 'undefined' && window.showAlert) window.showAlert(msg, 'error');
    else if (typeof window !== 'undefined' && window.showNotification) window.showNotification(msg, 'error');
}

function alertMsg(msg) {
    notifyError(msg);
}

function options(extra = {}) {
    return { projectScope: captureEntityProjectScope(), by: (typeof window !== 'undefined' && window.currentUser?.email) || null, ...extra };
}

function commit(announce, loanEmployeeIds, voice) {
    return saveApplicationData({ immediate: true, announce, loanEmployeeIds,
        ...(voice ? {requireLocalSuccess:true} : {}) });
}

/** Ejecuta una acción sobre el empleado elegido; si falla, muestra el error. */
function act(fn, announce, after = view => { view.modal = null; view.ask = null; view.fixWhy = ''; }, voice = null) {
    const emp = selectedEmployee();
    if (!emp) { alertMsg('Empleado no disponible en el proyecto activo'); return null; }
    try {
        const result = fn(emp);
        const saved = commit(typeof announce === 'function' ? announce(result) : announce, [emp.id], voice);
        update(after);
        if (voice) {
            return Promise.resolve(saved).then(outcome => {
                if (!outcome?.localOk || outcome.queuedOffline === false) {
                    alertMsg('No se pudo asegurar el guardado del abono. Se conserva el borrador. Revisa el saldo antes de reintentar.');
                    return null;
                }
                if (voicePaymentContext === voice) voicePaymentContext = null;
                voice.onSaved?.();
                return result;
            }, () => {
                alertMsg('No se confirmó el abono. Revisa el saldo antes de reutilizar el borrador.');
                return null;
            });
        }
        return result;
    } catch (error) {
        alertMsg(`❌ ${error.message}`);
        return null;
    }
}

function persistVoicePaymentDraft() {
    const m = ui().modal;
    if (m?.voice && voicePaymentContext) voicePaymentContext.onChange?.({
        amount: m.amount, date: m.date, note: m.note, channel: m.channel,
        period: m.period, target: m.target, spokenLoanNumber: m.spokenLoanNumber
    });
}
export function openVoiceAccountPaymentDraft(employeeId, context) {
    assertVoiceFormContext(context, employeeId);
    const emp = selectedEmployee();
    if (!emp || String(emp.id) !== String(employeeId)) throw Error('Selecciona la cuenta del empleado antes de revisar el abono.');
    if (ui().modal) throw Error('Cierra el formulario de préstamos abierto antes de revisar el abono de voz.');
    const draft = context.draft;
    let target = draft.target;
    if (target == null) {
        const numbers = getLoanNumbers(emp.loans || []);
        target = draft.spokenLoanNumber == null ? 'account' : (emp.loans || []).find(l => String(numbers.get(l.id)) === String(Number(draft.spokenLoanNumber)))?.id || '';
    }
    voicePaymentContext = context;
    lastFocusedBeforeModal = typeof document !== 'undefined' ? document.activeElement : null;
    ensureModalKeyHandler();
    update(view => { view.modal = { type: 'pay', ...draft, target, voice: { transcript: context.transcript, issues: context.issues, needsReview: context.needsReview } }; view.ask = null; });
    focusModalSoon();
}

// ─── Navegación ──────────────────────────────────────────────────────────────

export function laSetTab(tab) { update(view => { view.tab = tab === 'mov' ? 'mov' : 'loans'; view.ask = null; }); }
export function laToggleLoan(loanId) { update(view => { view.open = { ...(view.open || {}), [loanId]: !view.open?.[loanId] }; }); }
export function laToggleShowVoid() { update(view => { view.showVoid = !view.showVoid; }); }
export function laAsk(key, where) { update(view => { const id = `${key}#${where}`; view.ask = view.ask === id ? null : id; view.askRevision = selectedEmployee() ? loanDataKey([selectedEmployee()]) : null; view.fixWhy = ''; }); }
export function laCancelAsk() { update(view => { view.ask = null; view.fixWhy = ''; }); }
export function laFixWhy(value) { update(view => { view.fixWhy = String(value || ''); }, { redraw: false }); }
export function laVoiceChangeEmployee() {
    const context = voicePaymentContext;
    if (!context) return;
    try { assertVoiceFormContext(context, selectedEmployee()?.id); }
    catch (error) { alertMsg(error.message); return; }
    laClose(); context.changeEmployee?.();
}
export function laClose() {
    isImeComposing = false;
    imePendingPatch = false;
    persistVoicePaymentDraft();
    voicePaymentContext = null;
    update(view => { view.modal = null; });
    restoreFocusSoon();
}

// ─── Ventanas ────────────────────────────────────────────────────────────────

export function laOpen(type, loanId = null) {
    persistVoicePaymentDraft(); voicePaymentContext = null;
    const emp = selectedEmployee();
    if (!emp) return;
    const today = getDateKey(new Date());
    const periods = getAccountPayPeriods(today);
    const next = nextPayPeriod(periods, today);
    const summary = getAccountSummary(emp);
    const agreement = getActiveLoanAgreement(emp);
    const loan = loanId ? (emp.loans || []).find(l => String(l.id) === String(loanId)) : null;
    let modal = null;
    if (type === 'pay') {
        const owed = loan ? (summary.loans.find(x => x.loan.id === loan.id)?.balance || 0) : summary.balance;
        const closed = closedPeriodEnds();
        // Por defecto, la última nómina ya pagada (los abonos se anotan 1–3 días después del cierre del periodo).
        const lastOpen = [...periods].reverse().find(p => p.payDate <= today && !closed.has(p.end))
            || periods.find(p => p.payDate >= today && !closed.has(p.end));
        modal = { type, target: loan ? loan.id : 'account', amount: loan ? owed : Math.min(agreement?.amount || owed, owed), date: today, channel: 'payroll', period: lastOpen?.payDate || '', note: '' };
    } else if (type === 'refi') {
        // La nómina que no alcanzó ya se pagó: la última con día de pago hasta hoy.
        const recent = periods.filter(p => p.payDate <= today);
        const period = recent.at(-1)?.payDate || today;
        const sel = {};
        for (const item of summary.loans) sel[item.loan.id] = loan ? item.loan.id === loan.id : (!item.dueDate || item.dueDate <= period);
        const rate = Number((loan || summary.loans[0]?.loan)?.interestRate) || 20;
        modal = { type, only: loan ? loan.id : null, period, sel, rate, basis: 'balance', charge: 'yes', reason: '', note: '', plan: 'lump', count: 2, freq: 2 };
    } else if (type === 'loan') {
        const lastRate = Number([...(emp.loans || [])].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))[0]?.interestRate);
        modal = { type, amount: '', date: today, rate: Number.isFinite(lastRate) ? lastRate : 20, plan: 'lump', period: next?.payDate || '', count: 4, freq: 2, concept: '' };
    } else if (type === 'edit' && loan) {
        modal = { type, loanId: loan.id, amount: loan.principal, rate: loan.interestRate, date: loan.startDate, dueDate: loan.dueDate || getLoanDueDate(loan) || '', concept: loan.concept || '', reason: '' };
    } else if (type === 'close' && loan) {
        modal = { type, loanId: loan.id, reason: '', note: '' };
    } else if (type === 'unconsolidate' && loan) {
        modal = { type, loanId: loan.id };
    } else if (type === 'agree') {
        const future = periods.filter(p => p.payDate >= today);
        modal = agreement
            ? { type, amount: agreement.amount, startPayDate: agreement.startPayDate, interestMode: agreement.interestMode, rate: agreement.rate || 5, onNewLoan: agreement.onNewLoan, note: agreement.note || '' }
            : { type, amount: Math.max(suggestedAgreementMinimum(emp), 100), startPayDate: future[1]?.payDate || future[0]?.payDate || '', interestMode: AGREEMENT_INTEREST.NONE, rate: 5, onNewLoan: AGREEMENT_NEW_LOANS.INCLUDE, note: '' };
    }
    if (modal) {
        isImeComposing = false;
        imePendingPatch = false;
        if (!ui().modal) lastFocusedBeforeModal = typeof document !== 'undefined' ? document.activeElement : null;
        ensureModalKeyHandler();
        update(view => { view.modal = modal; view.ask = null; });
        focusModalSoon();
    }
}

const NUMERIC = new Set(['amount', 'rate', 'count', 'freq']);

let isImeComposing = false;
let imePendingPatch = false;

function focusSelectorOf(el) {
    if (!el) return null;
    if (el.id) return { id: el.id };
    const fn = el.getAttribute?.('data-app-fn');
    if (!fn) return null;
    const arg = el.getAttribute('data-arg');
    const arg2 = el.getAttribute('data-arg2');
    return { fn, arg, arg2 };
}

function findFocusTarget(container, desc) {
    if (!container || !desc) return null;
    if (desc.id) {
        const byId = document.getElementById(desc.id);
        return byId && container.contains(byId) ? byId : null;
    }
    const candidates = container.querySelectorAll('[data-app-fn]');
    for (const el of candidates) {
        if (el.getAttribute('data-app-fn') === desc.fn &&
            el.getAttribute('data-arg') === desc.arg &&
            el.getAttribute('data-arg2') === desc.arg2) {
            return el;
        }
    }
    return null;
}

function bindImeListeners() {
    if (typeof document === 'undefined' || globalThis.__loansImeBound) return;
    globalThis.__loansImeBound = true;
    document.addEventListener('compositionstart', (event) => {
        if (event.target?.closest?.('.la-ov')) isImeComposing = true;
    });
    document.addEventListener('compositionend', () => {
        if (!isImeComposing) return;
        isImeComposing = false;
        if (imePendingPatch) {
            imePendingPatch = false;
            patchAccountModal();
        }
    });
}

function patchAccountModal() {
    if (typeof document === 'undefined') return false;
    bindImeListeners();
    const overlay = document.querySelector('.la-ov');
    const mdEl = overlay?.querySelector?.('.la-md');
    const emp = selectedEmployee();
    const modal = ui().modal;
    if (!overlay || !mdEl || !emp || !modal) return false;
    const active = document.activeElement;
    const focusDesc = active && mdEl.contains(active) ? focusSelectorOf(active) : null;
    const selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    const selEnd = active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
    const overlayScrollTop = overlay.scrollTop || 0;
    const bodyEl = mdEl.querySelector('.la-md__b');
    const bodyScrollTop = bodyEl ? bodyEl.scrollTop : 0;

    const template = document.createElement('template');
    template.innerHTML = renderAccountModal(emp, modal).trim();
    const nextOverlay = template.content.firstElementChild;
    const nextMd = nextOverlay?.querySelector?.('.la-md');
    if (!nextOverlay || !nextMd) return false;
    overlay.className = nextOverlay.className;
    mdEl.className = nextMd.className;
    mdEl.innerHTML = nextMd.innerHTML;

    overlay.scrollTop = overlayScrollTop;
    const nextBody = mdEl.querySelector('.la-md__b');
    if (nextBody && bodyScrollTop) nextBody.scrollTop = bodyScrollTop;
    const nextFocus = findFocusTarget(mdEl, focusDesc);
    if (nextFocus && typeof nextFocus.focus === 'function') {
        try { nextFocus.focus({ preventScroll: true }); } catch (_) { nextFocus.focus(); }
        if (selStart !== null && typeof nextFocus.setSelectionRange === 'function') {
            try { nextFocus.setSelectionRange(selStart, selEnd ?? selStart); } catch (_) { /* input type does not support selection */ }
        }
    }
    return true;
}

/** Cambia un campo de la ventana y vuelve a calcular (parchea solo el contenido de .la-md). */
export function laField(field, value) {
    if (!ui().modal) return;
    bindImeListeners();
    update(view => {
        if (!view.modal) return;
        let next = value;
        if (NUMERIC.has(field)) next = String(value ?? '').replace(/[^0-9.]/g, '');
        view.modal = { ...view.modal, [field]: next };
        if (view.modal.type === 'refi' && field === 'period' && !view.modal.only) {
            const emp = selectedEmployee();
            const sel = {};
            for (const item of getAccountSummary(emp).loans) sel[item.loan.id] = !item.dueDate || item.dueDate <= next;
            view.modal.sel = sel;
        }
    }, { redraw: false });
    if (isImeComposing) {
        imePendingPatch = true;
        persistVoicePaymentDraft();
        return;
    }
    if (!patchAccountModal()) render();
    persistVoicePaymentDraft();
}

/** Campos de texto libre: se guardan sin redibujar para no mover el cursor. */
export function laFieldQuiet(field, value) {
    update(view => { if (view.modal) view.modal[field] = String(value ?? ''); }, { redraw: false });
    persistVoicePaymentDraft();
}

export function laToggleSel(loanId) {
    update(view => { if (view.modal?.sel) view.modal = { ...view.modal, sel: { ...view.modal.sel, [loanId]: !view.modal.sel[loanId] } }; });
}

export function laCopySummary() {
    const text = typeof document !== 'undefined' ? document.getElementById('la-wsum')?.innerText : '';
    if (!text) return;
    const done = () => window.showNotification?.('Resumen copiado', 'success');
    try { navigator.clipboard.writeText(text).then(done, () => alertMsg('Selecciona y copia el texto del resumen')); } catch (_) { alertMsg('Selecciona y copia el texto del resumen'); }
}

// ─── Guardar ─────────────────────────────────────────────────────────────────

/** Shared registration path for the account form and a confirmed voice draft. */
export async function registerNewAccountLoan(employeeId, draft, { period = null, voiceRequestId = null, confirmDuplicate = null, canProceed = null } = {}) {
    const snapshot = { ...draft };
    const scope = peekEntityScope();
    const uid = window.currentUser?.uid || null;
    const check = () => {
        canProceed?.();
        const current = peekEntityScope();
        if ((window.currentUser?.uid || null) !== uid || current.enabled !== scope.enabled || current.projectId !== scope.projectId || current.defaultProjectId !== scope.defaultProjectId) throw Error('Cambió la cuenta o proyecto. Revisa el borrador nuevamente.');
        const emp = (state.employees || []).find(e => String(e.id) === String(employeeId));
        if (!emp || !entityInScope(emp, current)) throw Error('Empleado no disponible en el proyecto activo');
        return emp;
    };
    // Cuotas: la nómina elegida (formulario o voz) es la de la primera cuota.
    if (snapshot.installmentMode === INSTALLMENT_MODE.INSTALLMENTS && !snapshot.firstDueDate &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(period || '')) && period > getDateKey(new Date())) {
        snapshot.firstDueDate = period;
    }
    let emp = check();
    const validation = validateLoanInput(snapshot);
    if (!validation.valid) throw Error(validation.errors.join('. '));
    const alreadyRegistered = () => {
        if (!voiceRequestId) return null;
        const entry = (state.employees || []).flatMap(e => (e.loans || []).map(loan => ({ employee: e, loan }))).find(item => item.loan.voiceRequestId === voiceRequestId);
        if (entry && String(entry.employee.id) !== String(employeeId)) throw Error('Esta grabación ya registró un préstamo para otro empleado. Graba una instrucción nueva.');
        return entry?.loan || null;
    };
    const registered = alreadyRegistered();
    if (registered) return registered;
    if (voiceRequestId && snapshot.installmentMode === INSTALLMENT_MODE.LUMP) {
        const today = getDateKey(new Date());
        if (!getAccountPayPeriods(today).some(p => p.payDate === period && p.payDate > today)) throw Error('Selecciona una fecha de cobro futura del calendario de nómina actual.');
    }
    const similar = findSimilarExistingLoan(emp, snapshot);
    if (similar) {
        const message = `Este empleado ya tiene un préstamo por el mismo monto con fecha cercana (${similar.concept || 'Préstamo'}, ${similar.startDate}). ¿Registrar de todas formas?`;
        if (confirmDuplicate) { if (!await confirmDuplicate(message)) return null; }
        else if (typeof window.showConfirm === 'function') {
            const accepted = await new Promise(resolve => window.showConfirm({ title: 'Préstamo parecido ya registrado', message: html`${message}`, confirmText: 'Sí, registrar igual', cancelText: 'Cancelar', type: 'warning', onConfirm: () => resolve(true), onCancel: () => resolve(false) }));
            if (!accepted) return null;
        }
    }
    emp = check();
    const existing = alreadyRegistered();
    if (existing) return existing;
    const number = nextLoanNumber(emp.loans);
    const created = createLoan(emp, snapshot, { projectScope: captureEntityProjectScope() });
    const loan = (emp.loans || []).find(item => item.id === created.id) || created;
    if (number) loan.number = number;
    if (snapshot.installmentMode === INSTALLMENT_MODE.LUMP && /^\d{4}-\d{2}-\d{2}$/.test(String(period || ''))) { loan.dueDate = period; loan.dueDateSetAt = Date.now(); }
    if (voiceRequestId) loan.voiceRequestId = voiceRequestId;
    commit(`Préstamo registrado: ${escapeHTML(loan.concept)}`, [emp.id]);
    update(view => { view.modal = null; view.tab = 'loans'; });
    return loan;
}

export function laSave() {
    const m = ui().modal;
    if (!m) return;
    const today = getDateKey(new Date());
    const periods = getAccountPayPeriods(today);
    const money = v => round2(Number(v) || 0);
    if (m.type === 'pay') {
        const context = m.voice ? voicePaymentContext : null;
        if (m.voice) {
            try {
                if (!context) throw Error('Vuelve a abrir el abono desde Voz.');
                assertVoiceFormContext(context, selectedEmployee()?.id);
                if (!validVoiceDate(m.date)) throw Error('Selecciona una fecha válida.');
                if (!['payroll', 'cash', 'transfer'].includes(m.channel)) throw Error('Selecciona la forma de pago.');
                if (!m.target) throw Error('Selecciona a qué préstamo aplicar el abono.');
                if (m.channel === 'payroll') {
                    const closed = closedPeriodEnds();
                    if (!periods.some(p => p.payDate === m.period && !closed.has(p.end))) throw Error('Selecciona un período de nómina abierto.');
                }
                const payments = (state.employees || []).flatMap(e => (e.loans || []).flatMap(l => l.payments || []));
                if (hasVoiceSource(payments, context)) throw Error('Esta grabación ya se utilizó para guardar un abono.');
            } catch (error) { alertMsg(error.message); return; }
        }
        const period = m.channel === 'payroll' ? periods.find(p => p.payDate === m.period) : null;
        const params = {
            amount: money(m.amount), date: m.date, note: m.note, recordedBy: options().by, channel: m.channel,
            ...(context ? { voiceRequestId: context.requestId, voiceActorUid: context.uid } : {}),
            payrollPeriodStart: period?.start, payrollPeriodEnd: period?.end
        };
        return act(emp => m.target === 'account' ? recordAccountPayment(emp, params, options()) : recordDirectPayment(emp, m.target, params, options()),
            r => `Abono registrado: ${money(m.amount).toFixed(2)}${r?.payments ? ` en ${r.payments.length} préstamo(s)` : ''}`, undefined, context);
    } else if (m.type === 'refi') {
        const failed = periods.find(p => p.payDate === m.period);
        const next = followingPayPeriod(periods, m.period);
        const loanIds = Object.entries(m.sel || {}).filter(([, on]) => on).map(([id]) => id);
        const isPending = m.charge !== 'no' && m.basis === 'pending';
        const isInstallments = isPending || m.plan === 'installments';
        const noInterest = isPending || m.charge === 'no';
        const rawCount = Number(m.count);
        const installmentCount = Number.isFinite(rawCount) ? Math.max(2, Math.round(rawCount)) : 2;
        if (isInstallments && installmentCount > VALIDATION.MAX_INSTALLMENTS) {
            alertMsg(`❌ Elige entre 2 y ${VALIDATION.MAX_INSTALLMENTS} cuotas`);
            return;
        }
        const rawFreq = Number(m.freq);
        const installmentFrequencyWeeks = VALIDATION.ALLOWED_FREQUENCY_WEEKS.includes(rawFreq) ? rawFreq : 2;
        act(emp => refinanceAccount(emp, {
            loanIds,
            interestRate: noInterest ? 0 : money(m.rate),
            noInterest,
            basis: isPending ? 'pending' : (m.charge === 'no' ? 'balance' : m.basis),
            reason: m.reason,
            note: m.note,
            date: m.period,
            payrollPeriodStart: failed?.start,
            payrollPeriodEnd: failed?.end,
            nextDueDate: next?.payDate,
            origin: m.only ? 'direct' : 'account',
            createdBy: options().by,
            ...(isInstallments ? { replacement: true, installmentCount, installmentFrequencyWeeks } : {})
        }, options()), r => isPending
            ? `Nuevo plan en ${installmentCount} cuotas para ${r.events.length} préstamo(s) (interés pendiente mantenido)`
            : isInstallments
                ? `Refinanciado en ${installmentCount} cuotas en ${r.events.length} préstamo(s) (+${r.total.toFixed(2)})`
                : (m.charge === 'no' ? `${r.events.length} préstamo(s) pasan a la nómina siguiente sin interés` : `Cargo de ${r.total.toFixed(2)} en ${r.events.length} préstamo(s)`));
    } else if (m.type === 'loan') {
        const emp = selectedEmployee();
        if (!emp) return;
        const draft = {
            principal: money(m.amount), interestRate: money(m.rate), startDate: m.date, concept: m.concept,
            installmentMode: m.plan === 'installments' ? INSTALLMENT_MODE.INSTALLMENTS : INSTALLMENT_MODE.LUMP,
            installmentCount: Math.max(2, Math.round(Number(m.count) || 2)), installmentFrequencyWeeks: Number(m.freq) || 2,
            ...(m.plan === 'installments' && /^\d{4}-\d{2}-\d{2}$/.test(String(m.period || '')) ? { firstDueDate: m.period } : {})
        };
        return registerNewAccountLoan(emp.id, draft, { period: m.plan === 'lump' ? m.period : null }).catch(error => alertMsg(`❌ ${error.message}`));
    } else if (m.type === 'edit') {
        const changes = { principal: money(m.amount), interestRate: money(m.rate), startDate: m.date, concept: m.concept };
        if (m.dueDate) changes.dueDate = m.dueDate;
        act(emp => editLoan(emp, m.loanId, changes, options({ reason: m.reason })), r => `Préstamo corregido: saldo ${r.balanceBefore.toFixed(2)} → ${r.balanceAfter.toFixed(2)}`);
    } else if (m.type === 'close') {
        act(emp => closeLoanWithReason(emp, m.loanId, { reason: m.reason, note: m.note, by: options().by }, options()), 'Préstamo cerrado');
    } else if (m.type === 'unconsolidate') {
        act(emp => undoConsolidation(emp, m.loanId, { by: options().by }),
            r => `Consolidación deshecha: ${r.sources.length} préstamos separados; se repartieron ${r.movedPayments.toFixed(2)} en abonos`, view => { view.modal = null; view.tab = 'loans'; });
    } else if (m.type === 'agree') {
        act(emp => saveLoanAgreement(emp, {
            amount: money(m.amount), startPayDate: m.startPayDate, interestMode: m.interestMode, rate: money(m.rate),
            onNewLoan: m.onNewLoan, note: m.note, by: options().by
        }, options()), a => `Acuerdo guardado: ${a.amount.toFixed(2)} por nómina`);
    }
}

// ─── Anular, ajustar, corregir cierre ────────────────────────────────────────

function refFromKey(key) {
    const [kind, a, b] = String(key).split('|');
    if (kind === 'tx') return { accountTxId: a };
    if (kind === 'pay') return { loanId: a, paymentId: b };
    if (kind === 'refi') return { loanId: a, refinancingId: b };
    return null;
}

function assertConfirmationCurrent(emp) {
    if (ui().askRevision && ui().askRevision !== loanDataKey([emp])) {
        throw new Error('Los movimientos cambiaron. Cierra y vuelve a revisar la confirmación.');
    }
}

export function laVoid(key) {
    const [kind, a, b] = String(key).split('|');
    if (kind === 'edit') return act(emp => { assertConfirmationCurrent(emp); return undoLoanEdit(emp, a, b, options()); }, 'Corrección deshecha');
    if (kind === 'close') return act(emp => { assertConfirmationCurrent(emp); return undoLoanClosure(emp, a, options()); }, 'Cierre deshecho: el préstamo volvió a abrirse');
    if (kind === 'agr') return act(emp => { assertConfirmationCurrent(emp); return cancelLoanAgreement(emp, a, options()); }, 'Acuerdo cancelado');
    const ref = refFromKey(key);
    if (!ref) return null;
    return act(emp => {
        assertConfirmationCurrent(emp);
        return voidAccountMovement(emp, ref, options());
    },
        r => `Movimiento anulado${r.reallocated?.length ? `; se volvieron a repartir ${r.reallocated.length} abono(s) posteriores` : ''}`);
}

export function laAdjust(key, date) {
    const ref = refFromKey(key);
    if (!ref) return null;
    const today = getDateKey(new Date());
    const period = getAccountPayPeriods(today).find(p => p.payDate === date);
    return act(emp => { assertConfirmationCurrent(emp); return voidAccountMovement(emp, ref, options({
        mode: VOID_MODE.ADJUST, date: date || today, reason: ui().fixWhy || '',
        payrollPeriodStart: period?.start, payrollPeriodEnd: period?.end
    })); }, 'Ajuste creado; el cierre no cambió');
}

export function laFix(key) {
    const ref = refFromKey(key);
    if (!ref) return null;
    const reason = String(ui().fixWhy || '').trim();
    if (reason.length < 3) { alertMsg('Escribe el motivo para corregir el cierre'); return null; }
    return act(emp => { assertConfirmationCurrent(emp); return voidAccountMovement(emp, ref, options({ mode: VOID_MODE.FIX_CLOSURE, reason })); },
        r => `Cierre corregido: saldo ${Number(r.before).toFixed(2)} → ${Number(r.after).toFixed(2)}`);
}

export function laRestoreConsolidation(loanId) {
    return act(emp => restoreConsolidation(emp, loanId, { by: options().by }), 'La consolidación volvió a quedar como antes');
}

/** Deshace todas las consolidaciones de la obra activa, después de confirmar con el total antes/después. */
export function laUndoAllConsolidations() {
    const employees = (state.employees || []).filter(emp => entityInScope(emp, peekEntityScope()));
    // De afuera hacia adentro: una consolidación de una consolidación se deshace en orden.
    const work = employees.flatMap(emp => consolidationUndoOrder(emp).map(c => ({ emp, id: c.loan.id })));
    if (!work.length) return;
    const total = list => round2(list.reduce((t, emp) => t + getAccountSummary(emp).balance, 0));
    const run = () => {
        const before = total(employees);
        const errors = [];
        let done = 0;
        for (const { emp, id } of work) {
            try { undoConsolidation(emp, id, { by: options().by, projectScope: captureEntityProjectScope() }); done++; } catch (error) { errors.push(error.message); }
        }
        const after = total(employees);
        commit(`Consolidaciones deshechas: ${done} de ${work.length}. Por cobrar ${before.toFixed(2)} → ${after.toFixed(2)}`, work.map(item => item.emp.id));
        if (errors.length) alertMsg(`No se pudieron deshacer ${errors.length}: ${errors.join(' · ')}`);
        render();
    };
    if (typeof window !== 'undefined' && typeof window.showConfirm === 'function') {
        window.showConfirm({
            title: 'Deshacer consolidaciones',
            message: `Se deshacen ${work.length} consolidación(es): los préstamos de origen se reabren con su capital e interés reales y los abonos del consolidado se reparten entre ellos. Lo que deben en total no cambia (${total(employees).toFixed(2)}). Cada una se puede revertir desde la ficha con «Volver a consolidar».`,
            confirmText: 'Sí, deshacer todas', cancelText: 'Cancelar', type: 'warning', onConfirm: run
        });
        return;
    }
    alertMsg('No se pudo mostrar la confirmación. Recarga la página antes de deshacer consolidaciones.');
}

function scopedEmployees() {
    return (state.employees || []).filter(emp => entityInScope(emp, peekEntityScope()));
}

/** Completa los datos viejos (número fijo, nómina de cobro, origen de abonos) de la obra activa. */
export function laApplyBackfill() {
    const employees = scopedEmployees();
    const payPeriod = getActivePayrollSettings(state).payPeriod;
    const plan = planLoanBackfill(employees, payPeriod);
    if (!plan.total) return;
    const run = () => {
        const counts = applyLoanBackfill(employees, payPeriod);
        commit(`Datos completados: ${counts.numbers} números, ${counts.dueDates} nóminas de cobro, ${counts.payrollPayments + counts.directPayments + counts.reviewPayments} orígenes (${counts.reviewPayments} por revisar)`, employees.map(emp => emp.id));
        render();
    };
    if (typeof window !== 'undefined' && typeof window.showConfirm === 'function') {
        window.showConfirm({
            title: 'Completar datos de préstamos',
            message: html`Solo se rellenan datos que faltan; no cambian montos ni saldos.<br>· ${plan.numbers} préstamos reciben su número fijo<br>· ${plan.dueDates} préstamos reciben su nómina de cobro (la del periodo en que se entregaron) y ${plan.refinancings} refinanciamientos la nómina siguiente<br>· ${plan.payrollPayments} abonos quedan como descuento de nómina (caen junto al día de pago)${plan.directPayments ? html`<br>· ${plan.directPayments} abonos anulados quedan como directos` : ''}<br>· ${plan.reviewPayments} abonos fuera de los días de pago quedan para revisar uno por uno`,
            confirmText: 'Completar', cancelText: 'Cancelar', type: 'info', onConfirm: run
        });
        return;
    }
    alertMsg('No se pudo mostrar la confirmación. Recarga la página antes de completar datos.');
}

/** Abono revisado: arg = "empId|loanId|paymentId", kind = 'payroll' | 'direct'. */
export function laReviewPayment(ref, kind) {
    const [empId, loanId, paymentId] = String(ref).split('|');
    const emp = scopedEmployees().find(e => String(e.id) === empId);
    if (!emp) return;
    try {
        resolvePaymentReview(emp, loanId, paymentId, kind === 'payroll' ? 'payroll' : 'direct', getActivePayrollSettings(state).payPeriod);
        commit(kind === 'payroll' ? 'Abono marcado como descuento de nómina' : 'Abono marcado como directo', [emp.id]);
        render();
    } catch (error) { alertMsg(`❌ ${error.message}`); }
}

// ─── Pantalla principal: avisos y riesgo ──────────────────────────────────────

function portfolioState(fn) {
    stateManager.batchSetState(() => {
        // Al abrir la pantalla sin haber tocado nada todavía no existe loansLedger.
        if (!state.loansLedger) state.loansLedger = {};
        if (!state.loansLedger.portfolio) state.loansLedger.portfolio = { alertPanel: null, riskLevel: 0 };
        fn(state.loansLedger.portfolio);
    });
    render();
}
export function openPortfolioNotice(key) {
    clearLoansEmployee();
    stateManager.batchSetState(() => {
        const ledger = state.loansLedger;
        if (!ledger.portfolio) ledger.portfolio = { riskLevel: 0 };
        const p = ledger.portfolio;
        p.alertsOpen = true;
        p.alertPanel = ['dup','risk','closures','inactive','review'].includes(key) ? key : null;
        p.fromHeader = true;
    });
}
export function lpToggleAlerts() {
    portfolioState(p => {
        const open = !(p.alertsOpen ?? readLoanUiMemory().alertsOpen ?? false);
        p.alertsOpen = open;
        if (!open) p.fromHeader = false;
        saveLoanUiMemory({ alertsOpen: open });
    });
}
export function lpAlertPanel(key) {
    if (key === 'inactive-filter') return;
    portfolioState(p => { p.alertPanel = p.alertPanel === key ? null : String(key); p.alertsOpen = true; });
}
export function lpRiskLevel(level) { portfolioState(p => { p.riskLevel = Number(level) || 0; }); }
export function lpTip(key) { portfolioState(p => { p.tip = p.tip === key ? null : String(key); }); }
export function lpCard(key, where) {
    portfolioState(p => {
        if (where === 'aside') {
            const current = p.asideCard === undefined ? (readLoanUiMemory().asideCard ?? null) : p.asideCard;
            p.asideCard = current === key ? null : String(key);
            saveLoanUiMemory({ asideCard: p.asideCard });
        } else {
            p.card = p.card === key ? null : String(key);
        }
    });
}

export function lpToggleDay(dayKey) {
    const key = String(dayKey || '');
    if (!key) return;
    portfolioState(p => {
        const open = { ...(p.openDays || {}) };
        if (open[key]) delete open[key];
        else open[key] = true;
        p.openDays = open;
    });
}
let _currentDayKeys = [];

export function setCurrentDayKeys(keys = []) {
    _currentDayKeys = Array.isArray(keys) ? keys.map(String).filter(Boolean) : [];
}

export function lpToggleAllDays(expand, keysCsv = '') {
    portfolioState(p => {
        const shouldOpen = expand === true || expand === 1 || expand === '1' || expand === 'true';
        if (!shouldOpen) { p.openDays = {}; return; }
        const keys = keysCsv ? String(keysCsv).split(',').map(s => s.trim()).filter(Boolean) : _currentDayKeys;
        const open = {};
        for (const k of keys) open[k] = true;
        p.openDays = open;
    });
}
export function lpToggleExcludeRefi() {
    portfolioState(p => {
        const next = !(p.excludeRefinanced ?? readLoanUiMemory().excludeRefinanced ?? false);
        p.excludeRefinanced = next;
        saveLoanUiMemory({ excludeRefinanced: next });
    });
}

export function laUndoClosure(loanId) { return act(emp => undoLoanClosure(emp, loanId, options()), 'Cierre deshecho'); }
export function laCancelAgreement(id) { return act(emp => cancelLoanAgreement(emp, id, options()), 'Acuerdo cancelado'); }

export function registerLoanAccountGlobals() {
    if (typeof window === 'undefined') return;
    ensureModalKeyHandler();
    registerLoanExportGlobals();
    registerConsolidationReviewGlobals();
    Object.assign(window, {
        laUseClassicView, laSetTab, laToggleLoan, laToggleShowVoid, laAsk, laCancelAsk, laFixWhy, laClose,
        laOpen, laField, laFieldQuiet, laVoiceChangeEmployee, laToggleSel, laCopySummary, laSave, laVoid, laAdjust, laFix,
        laUndoClosure, laCancelAgreement, laRestoreConsolidation, laUndoAllConsolidations, laApplyBackfill, laReviewPayment,
        lpToggleAlerts, lpAlertPanel, lpRiskLevel, lpTip, lpCard,
        lpToggleDay, lpToggleAllDays, lpToggleExcludeRefi
    });
}

// LOAN_STATUS y REFINANCE_REASON se reexportan para pruebas de la vista.
export { LOAN_STATUS, REFINANCE_REASON };
