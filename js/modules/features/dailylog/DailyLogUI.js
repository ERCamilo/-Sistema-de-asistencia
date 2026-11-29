import { auth } from '../../data/firebase.js';
import { state } from '../../core/AppState.js';
import { render } from '../../core/RenderManager.js';
import { escapeAttr, escapeHTML } from '../../utils/Sanitize.js';
import { peekEntityScope } from '../projects/ProjectContext.js';
import { isLocalDataWipeInProgress } from '../../services/PersistenceService.js';
import { dailyLogDate, DAILY_EVENT_TYPES, validDailyLogDate } from './DailyLogModel.js';
import { readDailyAttendance, readDailyCash } from './DailyLogSources.js';
import { pullDailyLogEvents, readLocalDailyLog, saveDailyLogEvent, syncDailyLogEvents } from './DailyLogStore.js';

let view = null;
let projectName = () => 'Obra actual';
const dateLabel = day => new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
const money = cents => new Intl.NumberFormat('es-DO', {style:'currency', currency:'DOP'}).format(cents / 100);
const button = (text, action, attrs = '') => `<button type="button" data-app-fn="${action}" ${attrs}>${text}</button>`;
const bind = value => `data-arg="${escapeAttr(value)}"`;

function current(v) {
    const scope = peekEntityScope();
    return !!v && view === v && state.showNotesCenter && !isLocalDataWipeInProgress()
        && auth.currentUser?.uid === v.uid && scope.enabled && scope.projectId === v.projectId;
}

function contextFor(v) {
    const day = v.day;
    const scope = peekEntityScope();
    return { uid: v.uid, projectId: v.projectId, day, scope, isCurrent: () => current(v) && v.day === day };
}

function refresh(v) {
    const context = contextFor(v);
    const generation = ++v.generation;
    const stillCurrent = () => context.isCurrent() && v.generation === generation;
    function apply(field, value) {
        if (!stillCurrent()) return;
        v[field] = value;
        render();
    }
    readDailyAttendance(context).then(result => apply('attendance',result)).catch(() => apply('attendance',{source:'unavailable'}));
    readDailyCash(context).then(result => apply('cash',result)).catch(error =>
        apply('cash',{source:error?.code === 'permission-denied' ? 'forbidden' : 'unavailable'}));
    (async () => {
        apply('events', await readLocalDailyLog(context));
        if (!stillCurrent() || navigator.onLine === false) return;
        await syncDailyLogEvents(v.uid);
        if (!stillCurrent()) return;
        apply('eventsConfirmed', await pullDailyLogEvents({ ...context, isCurrent: stillCurrent }));
        apply('events', await readLocalDailyLog(context));
    })().catch(() => {
        apply('eventsConfirmed',false);
        if (v.events === null) apply('eventsUnavailable',true);
    });
}

function openDailyLog() {
    const uid = auth.currentUser?.uid;
    const scope = peekEntityScope();
    if (!uid || !scope.enabled || !scope.projectId) {
        window.showNotification?.('Inicia sesión y selecciona una obra para abrir la bitácora.', 'warning');
        return;
    }
    view = { uid, projectId:scope.projectId, day:dailyLogDate(), generation:0, events:null };
    render();
    refresh(view);
}

function setDailyLogDay(day) {
    if (!current(view) || !validDailyLogDate(day) || view.saving || day === view.day) return;
    Object.assign(view, {day, attendance:null, cash:null, events:null, eventsConfirmed:false, eventsUnavailable:false, editor:null, error:null});
    render();
    refresh(view);
}

function stepDailyLogDay(amount) {
    if (!current(view) || ![-1,1].includes(amount)) return;
    const date = new Date(view.day + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate()+amount);
    setDailyLogDay(date.toISOString().slice(0,10));
}

function editDailyLogEvent(id) {
    if (!current(view) || view.saving) return;
    const event = id ? view.events?.find(row => row.eventId === id) : null;
    if (id && (!event || event.deletedAt || event.conflict)) return;
    view.editor = { previous:event, kind:event?.kind ?? 'other', time:event?.time ?? '', description:event?.description ?? '' };
    render();
    requestAnimationFrame(() => document.getElementById('daily-log-description')?.focus({preventScroll:true}));
}

function updateDailyLogDraft(field, value) {
    if (current(view) && view.editor && ['kind','description','time'].includes(field)) view.editor[field] = value;
}

async function commit(fields, previous) {
    const v = view;
    if (!current(v) || v.saving) return;
    const context = contextFor(v);
    v.saving = true;
    v.error = null;
    render();
    try {
        const saved = await saveDailyLogEvent(context,fields,previous);
        if (!context.isCurrent()) return;
        const events = v.events || [];
        v.events = [...events.filter(row => row.eventId !== saved.eventId), saved];
        v.editor = null;
    } catch (error) {
        if (context.isCurrent()) v.error = error.message || 'No se pudo guardar el evento.';
    } finally {
        v.saving = false;
        if (context.isCurrent()) {
            render();
            if (!v.error) refresh(v);
        }
    }
}

function changeDailyLogEvent(id, command) {
    const row = current(view) && view.events?.find(event => event.eventId === id);
    if (!row || row.conflict) return;
    if (command === 'restore' && row.deletedAt) return commit({...row, deleted:false},row);
    if (command !== 'trash' || row.deletedAt) return;
    const context = contextFor(view);
    window.showConfirm?.({
        title:'Enviar evento a papelera', message:'Podrás restaurarlo desde la papelera de este día.',
        confirmText:'Enviar a papelera', cancelText:'Cancelar', type:'warning',
        onConfirm: () => { if (context.isCurrent()) commit({...row,deleted:true},row); }
    });
}

const sourceMessage = source => ({
    partial:'Datos locales. La sincronización puede estar pendiente.',
    unavailable:'Datos no disponibles.',
    loading:'Cargando…'
}[source] || '');

function summary(title, result, rows, total) {
    if (result?.source === 'forbidden') return '';
    const source = result?.source || 'loading';
    return `<section class="daily-log__card"><h2>${title}</h2>
        ${result?.total != null && (source === 'confirmed' || result.total > 0) ? `<strong class="daily-log__total">${total}</strong>` : ''}
        ${rows || ''}${sourceMessage(source) ? `<p class="daily-log__hint">${sourceMessage(source)}</p>` : ''}</section>`;
}

function cashBreakdown(cash) {
    if (!cash?.categories?.length) return '';
    return cash.categories.map(([category, cents]) => `<details class="daily-log__category">
        <summary>${escapeHTML(category)} <b>${money(cents)}</b></summary>
        <ul>${cash.expenses.filter(expense => expense.category === category).map(expense =>
            `<li>${escapeHTML(expense.description)} <b>${money(expense.cents)}</b></li>`).join('')}</ul>
    </details>`).join('');
}

function eventRows(v) {
    const rows = (v.events || []).filter(row => Boolean(row.deletedAt) === Boolean(v.trash))
        .sort((a,b) => (a.time || '24:00').localeCompare(b.time || '24:00') || a.createdAt - b.createdAt);
    return rows.map(row => {
        const id = bind(row.eventId);
        return `<article class="daily-log__card daily-log__event">
            <strong>${escapeHTML(row.time || 'Sin hora')} · ${escapeHTML(DAILY_EVENT_TYPES[row.kind] || 'Evento')}</strong>
            <p>${escapeHTML(row.description)}</p>
            ${row.conflict ? '<small>Conflicto de sincronización. La edición sigue en este dispositivo.</small>' : row.pending ? '<small>Pendiente de sincronizar</small>' : ''}
            <div class="daily-log__buttons">
                ${v.trash ? button('Restaurar','changeDailyLogEvent',`${id} data-arg2="restore"`) :
                    button('Editar','editDailyLogEvent',id) + button('Papelera','changeDailyLogEvent',`${id} data-arg2="trash"`)}
            </div></article>`;
    }).join('');
}

export function DailyLogView() {
    if (!current(view)) return '';
    const v = view;
    const a = v.attendance;
    const c = v.cash;
    const events = eventRows(v);
    const editor = v.editor;
    return `<div class="modal-overlay notes-center daily-log" role="dialog" aria-modal="true" aria-labelledby="daily-log-title">
        <section class="notes-center__shell" ${editor ? 'inert' : ''}>
            <header class="notes-center__header">
                ${button('‹','closeDailyLog','aria-label="Volver a Notas" data-history-close')}
                <div class="daily-log__title"><h1 id="daily-log-title">Bitácora</h1><span>${escapeHTML(projectName() || 'Obra actual')}</span></div>
                ${button('↻','refreshDailyLog','aria-label="Actualizar bitácora"')}
            </header>
            <div class="daily-log__date">
                ${button('‹','stepDailyLogDay','data-arg="-1" aria-label="Día anterior"')}
                <input aria-label="Fecha de la bitácora" type="date" value="${escapeAttr(v.day)}" onchange="setDailyLogDay(this.value)">
                ${button('›','stepDailyLogDay','data-arg="1" aria-label="Día siguiente"')}
            </div>
            <div class="notes-center__body">
                ${summary('Asistencia',a,a?.positions?.length ? `<ul>${a.positions.map(p => `<li>${escapeHTML(p.name)} <b>${p.count}</b></li>`).join('')}</ul>${a.multiple ? `<p class="daily-log__hint">Personas que figuran en más de un puesto: ${a.multiple}.</p>` : ''}` : '', `${a?.total} presentes`)}
                                ${summary('Caja chica',c,cashBreakdown(c), c?.total == null ? '' : `${money(c.total)} en gastos`)}
                <div class="daily-log__section"><h2>${v.trash ? 'Papelera' : 'Eventos'}</h2>${button(v.trash ? 'Ver eventos' : 'Papelera','toggleDailyLogTrash')}</div>
                ${events || `<p class="daily-log__hint">${v.eventsUnavailable ? 'No se pudo leer el historial de eventos.' : v.events === null ? 'Cargando eventos…' : v.eventsConfirmed ? 'No hay eventos en esta vista.' : 'No hay eventos guardados en este dispositivo.'}</p>`}
                ${v.error && !editor ? `<p role="alert">${escapeHTML(v.error)}</p>` : ''}
            </div>
            ${!v.trash ? `<footer class="notes-center__footer">${button('+ Agregar evento','editDailyLogEvent','class="notes-center__primary"')}</footer>` : ''}
        </section>
        ${editor ? `<div class="daily-log__scrim"><section class="daily-log__sheet" role="dialog" aria-modal="true" aria-labelledby="daily-log-event-title">
            <header class="daily-log__section"><h2 id="daily-log-event-title">${editor.previous ? 'Editar evento' : 'Nuevo evento'}</h2>
                ${button('×','closeDailyLogEditor',`aria-label="Cerrar editor" data-history-close ${v.saving ? 'disabled' : ''}`)}</header>
            <p class="daily-log__hint">${escapeHTML(projectName())} · ${escapeHTML(dateLabel(v.day))}</p>
            <form onsubmit="event.preventDefault();submitDailyLogEvent()">
                <label>Tipo<select onchange="updateDailyLogDraft('kind',this.value)">${Object.entries(DAILY_EVENT_TYPES).map(([key,label]) =>
                    `<option value="${key}" ${editor.kind === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
                <label>Hora opcional<input type="time" value="${escapeAttr(editor.time)}" oninput="updateDailyLogDraft('time',this.value)"></label>
                <label>Descripción<textarea id="daily-log-description" required maxlength="2000" rows="4" oninput="updateDailyLogDraft('description',this.value)">${escapeHTML(editor.description)}</textarea></label>
                ${v.error ? `<p role="alert">${escapeHTML(v.error)}</p>` : ''}
                <div class="daily-log__buttons">${button('Cancelar','closeDailyLogEditor',v.saving ? 'disabled' : '')}
                    <button type="submit" class="notes-center__primary" ${v.saving ? 'disabled' : ''}>${v.saving ? 'Guardando…' : 'Guardar evento'}</button></div>
            </form></section></div>` : ''}
    </div>`;
}

export function registerDailyLogActions(getProjectName) {
    projectName = getProjectName;
    Object.assign(window,{
        openDailyLog, setDailyLogDay, stepDailyLogDay, editDailyLogEvent, updateDailyLogDraft, changeDailyLogEvent,
        closeDailyLog() { if (!view?.saving) { view=null; render(); } },
        closeDailyLogEditor() {
            if (current(view) && !view.saving) {
                view.editor=null;
                view.error=null;
                render();
            }
        },
        submitDailyLogEvent() {
            if (current(view) && view.editor) return commit(view.editor,view.editor.previous);
        },
        toggleDailyLogTrash() { if (current(view)) { view.trash=!view.trash; render(); } },
        refreshDailyLog() { if (current(view)) refresh(view); }
    });
    window.addEventListener('online', () => {
        if (current(view)) refresh(view);
        else syncDailyLogEvents(auth.currentUser?.uid).catch(() => {});
    });
}
