import { BUILD } from '../../config/BuildInfo.js';
import { html } from '../../utils/SafeHtml.js';
import { canConfirm, selectedPlan } from '../../features/attendance/RevisionesWorkspace.js';
import { formatDay, disabled, applyReviewColors } from './RevisionesViewUtils.js';
import { positionsView, matrix, renderEstimate } from './RevisionesPositionsView.js';

function daysView(s) {
    const days = s.work.days;
    const ready = days.filter(d => canConfirm(d) && !s.confirmed.has(d.date));
    return html`<div class="sc-stack">
        <div class="sc-split"><h3>Días para importar</h3>
            <button type="button" data-confirm-day="" ${disabled(!ready.length)}>Confirmar resueltos · ${ready.length}</button></div>
        <p>Confirma los días que quieres importar. Solo se incluyen las jornadas recibidas de Revisiones. Si cambias una decisión se reabre ese día.</p>
        ${days.map(d => {
            const done = s.confirmed.has(d.date);
            const state = done ? 'Confirmado' : d.blocked ? 'Con bloqueos' : d.conflicts ? 'Por revisar' : d.ready ? 'Resuelto' : 'Sin cambios';
            return html`<div class="rv-day" data-review-date="${d.date}">
                <div><strong>${formatDay(d.date)}</strong>
                    <small>${d.total} ${d.total === 1 ? 'recibida' : 'recibidas'} · ${d.ready} para importar</small>
                    ${d.blocked || d.conflicts ? html`<small>${d.conflicts} por decidir · ${d.blocked} ${d.blocked === 1 ? 'bloqueada' : 'bloqueadas'}</small>` : ''}
                </div>
                <span class="sc-badge ${done ? 'sc-ok' : d.conflicts || d.blocked ? 'sc-warn' : ''}">${state}</span>
                <div class="sc-inline"><button type="button" data-day-review="${d.date}">Ver día</button>
                ${canConfirm(d) ? html`<button type="button" class="${done ? 'sc-text' : 'sc-ok'}" data-confirm-day="${d.date}">
                    ${done ? 'Reabrir' : 'Confirmar'}</button>` : ''}</div>
            </div>`;
        })}
    </div>`;
}

function history(s) {
    const w = s.work;
    return html`<div class="sc-stack">
        <div class="sc-split"><h3>Historial de esta consulta</h3>
            <button type="button" data-redo-review ${disabled(!w.redo.length)}>Rehacer</button></div>
        <small>Puedes deshacer los cambios hasta importar o volver a consultar. Los cambios ya guardados en la asistencia se conservan.</small>
        ${w.history.length ? html`<div class="sc-list">${w.history.slice().reverse().map(entry => html`<p>
            <span>${entry.label}</span>${entry.entries.length > 1 ? html`<strong>${entry.entries.length} jornadas</strong>` : ''}
        </p>`)}</div>` : html`<p>Aún no hay decisiones en esta consulta.</p>`}
    </div>`;
}

export function proposal({ label, changes }) {
    return html`<div class="sc-stack">
        <h3>${label}</h3>
        <p>${changes.length === 1 ? 'Se cambiará 1 jornada' : 'Se cambiarán ' + changes.length + ' jornadas'} de este empleado. Las decisiones anteriores se reemplazarán y los días afectados se reabrirán.</p>
        <div class="sc-inline">${changes.map(([key]) => html`<span class="sc-badge">${formatDay(key.slice(-10))}</span>`)}</div>
        <div class="sc-actions"><button type="button" data-cancel-batch>Cancelar</button>
            <button type="button" class="sc-primary" data-accept-batch>Aplicar cambios</button></div>
    </div>`;
}

function progress(s) {
    const w = s.work;
    const total = s.rows.length;
    const blocked = w.days.reduce((sum, day) => sum + day.blocked, 0);
    const pending = s.plan.conflicts.length;
    const resolved = total - pending - blocked;
    const pendingPositions = w.groups.reduce((n, group) => n + group.pending, 0);
    const nav = [['positions','Puestos',pendingPositions], ['list','Jornadas',total], ['days','Días',w.days.length]];
    return html`<div class="rv-progress">
        <div class="sc-split">
            <strong>${resolved} de ${total} ${total === 1 ? 'resuelta' : 'resueltas'}</strong>
            <span>${pending} por decidir · ${blocked} ${blocked === 1 ? 'bloqueada' : 'bloqueadas'}</span>
        </div>
        <progress value="${resolved}" max="${total || 1}" aria-label="Jornadas resueltas"></progress>
        <div class="sc-switch" role="group" aria-label="Vistas de conciliación">
            ${nav.map(([view, name, count]) => html`<button type="button" aria-pressed="${String(view === w.view)}" data-rv-view="${view}">
                ${name} <span>${count}</span>
            </button>`)}
        </div>
        <div class="sc-split rv-toolbar">
            <div class="sc-inline">
                <button type="button" data-undo-review class="sc-text" ${disabled(!w.history.length)}>↶ Deshacer</button>
                <button type="button" data-rv-view="history" class="sc-text">Historial</button>
            </div>
            <div class="sc-inline">
                <div class="sc-inline" data-save-status role="status">${saveStatus(s)}</div>
                ${s.drafts ? html`<button type="button" class="sc-text" data-rv-view="draft">Borrador</button>` : ''}
            </div>
        </div>
    </div>`;
}

export function saveStatus(s) {
    if (!s.drafts) return '';
    return html`<small>${s.saveMessage}</small>
        ${s.saveFailed ? html`<button type="button" data-save-again>Reintentar</button>` : ''}`;
}

export function workspaceView(s, list, draft) {
    const w = s.work;
    if (s.editor) return positionsView(s);
    return html`<div class="sc-stack">
        ${progress(s)}
        ${w.view === 'positions' ? positionsView(s) : w.view === 'days' ? daysView(s) :
            w.view === 'history' ? history(s) : w.view === 'draft' ? draft(s) : list(s)}
        ${footer(s)}
    </div>`;
}

function footer(s) {
    const w = s.work;
    const enabled = !w.needsDate;
    const count = enabled ? selectedPlan(s.plan, s.confirmed).toApply.length : 0;
    return html`        <div class="sc-actions rv-footer">
            <small>${s.confirmed.size ? s.confirmed.size === 1 ? '1 día confirmado' : s.confirmed.size + ' días confirmados' :
                w.needsDate ? 'Confirma un día para continuar' : 'Todas las jornadas listas'}</small>
            ${w.needsDate && w.view !== 'days' ? html`<button type="button" data-rv-view="days">Elegir días</button>` :
                w.byDay && !s.confirmed.size && s.plan.toApply.length ? html`<button type="button" data-all-ready>Incluir todas las jornadas listas</button>` : ''}
            <button type="button" class="sc-primary" data-preview-import ${disabled(!count)}>
                ${s.confirmed.size ? 'Revisar confirmadas' : 'Revisar importación'} · ${count}
            </button>
        </div>
`;
}

// Conservar el nodo de la tabla, el desplazamiento y las filas sin cambios.
export function patchPositions(s, changed) {
    if (s.work.view !== 'positions') return false;
    const root = s.modal.element;
    const current = root.querySelector('.rv-matrix');
    const actions = root.querySelector('.rv-footer');
    if (!current || !actions || current.querySelector('[data-editor]')) return false;
    const group = s.work.group;
    const keys = new Set(changed.map(([key]) => key));
    for (const el of current.querySelectorAll('[data-mark]')) {
        const marked = s.work.marked.has(el.dataset.mark);
        el.checked = marked;
        el.closest('tr').classList.toggle('rv-marked', marked);
    }
    const temp = document.createElement('template');
    temp.innerHTML = String(matrix(s, group, keys));
    applyReviewColors(temp.content);
    const next = temp.content.firstElementChild;
    const rows = new Map([...current.querySelectorAll('[data-job-row]')].map(el => [el.dataset.jobRow, el]));
    const focused = document.activeElement;
    const previous = focused?.dataset?.cell;
    const job = focused?.dataset?.job;
    for (const row of next.querySelectorAll('[data-job-row]')) rows.get(row.dataset.jobRow)?.replaceWith(row);
    // No mover la tabla a un fragmento desconectado: se perderían el foco y el scroll.
    for (const selector of ['[data-matrix-tools]', 'thead']) {
        current.querySelector(selector).replaceWith(next.querySelector(selector));
    }
    const opened = current.querySelector('[data-impact]')?.open;
    if (changed.length) current.querySelector('tfoot').replaceWith(next.querySelector('tfoot'));
    const bottom = current.querySelector('[data-matrix-bottom]');
    const updated = next.querySelector('[data-matrix-bottom]');
    if (changed.length) bottom.replaceWith(updated);
    else bottom.firstElementChild.replaceWith(updated.firstElementChild);
    const panel = current.querySelector('[data-impact]');
    if (changed.length && opened && panel) {
        panel.open = true;
        renderEstimate(s, panel);
    }
    if (changed.length) patchSummary(s);
    const affected = new Set(changed.map(([key]) => key.slice(0, -11)));
    if (affected.size) for (const el of root.querySelectorAll('[data-person]')) {
        if (!affected.has(el.dataset.person)) continue;
        const g = s.work.groupMap.get(el.dataset.person);
        if (!g) continue;
        const badge = el.querySelector('.sc-badge');
        const value = String(g.pending || '✓');
        if (badge.textContent === value) continue;
        badge.className = 'sc-badge ' + (g.pending ? 'sc-warn' : 'sc-ok');
        badge.textContent = value;
    }
    if (previous) [...current.querySelectorAll('[data-cell]')].find(el =>
        el.dataset.cell === previous && el.dataset.job === job)?.focus({ preventScroll:true });
    return true;
}

export function patchSummary(s) {
    const root = s.modal.element;
    root.querySelector('.rv-progress').outerHTML = String(progress(s));
    const template = document.createElement('template');
    template.innerHTML = String(footer(s));
    root.querySelector('.rv-footer').replaceChildren(...template.content.firstElementChild.childNodes);
}

export function patchDays(s) {
    if (s.work.view !== 'days') return false;
    const root = s.modal.element;
    const template = document.createElement('template');
    template.innerHTML = String(daysView(s));
    const buttons = template.content.querySelectorAll('[data-confirm-day]');
    const active = document.activeElement;
    const date = active?.dataset?.confirmDay;
    const days = template.content.querySelectorAll('[data-review-date]');
    const current = root.querySelectorAll('[data-review-date]');
    if (days.length !== current.length) return false;
    root.querySelector('[data-confirm-day]').replaceWith(buttons[0]);
    days.forEach((day, i) => {
        if (!current[i].isEqualNode(day)) current[i].replaceWith(day);
    });
    patchSummary(s);
    if (date !== undefined && !active.isConnected) {
        [...root.querySelectorAll('[data-confirm-day]')].find(b => b.dataset.confirmDay === date)?.focus({ preventScroll:true });
    }
    return true;
}

// Medición local bajo demanda. No lee el contenido de las jornadas ni envía telemetría.
export function measureReview(s) {
    if (s.measuring || document.hidden || s.signal.aborted) return;
    const root = s.modal.element;
    const show = (running, text) => {
        s.measuring = running;
        s.measurement = text;
        const button = root.querySelector('[data-measure-review]');
        if (button) button.disabled = running;
        const report = root.querySelector('[data-review-report]');
        if (report) report.textContent = text;
    };
    show(true, 'Midiendo durante 10 s. Mantén la pestaña visible.');
    let last = performance.now(), longest = 0, gaps = 0, frame, changes = 0, tasks = 0, blocked = 0;
    const mutations = new MutationObserver(() => { changes++; });
    mutations.observe(root, { childList:true, subtree:true, attributes:true, characterData:true });
    const sample = () => {
        const now = performance.now();
        const delay = now - last;
        longest = Math.max(longest, delay);
        if (delay >= 50) gaps++;
        last = now;
        frame = requestAnimationFrame(sample);
    };
    const collect = entries => {
        for (const entry of entries) {
            tasks++;
            blocked += entry.duration;
        }
    };
    let observer;
    if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
        observer = new PerformanceObserver(list => collect(list.getEntries()));
        observer.observe({ type: 'longtask' });
    }
    const finish = () => {
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        mutations.disconnect();
        if (observer) {
            collect(observer.takeRecords());
            observer.disconnect();
        }
        document.removeEventListener('visibilitychange', finish);
        s.signal.removeEventListener('abort', finish);
        if (s.signal.aborted) return;
        longest = Math.max(longest, performance.now() - last);
        const cpu = observer ? tasks + ' tareas largas (' + Math.round(blocked) + ' ms)' : 'Tareas largas no disponibles';
        show(false, document.hidden ? 'Medición interrumpida al ocultar la pestaña.' :
            'SA ' + BUILD + ' · 10 s · ' + cpu + ' · ' + gaps + ' intervalos ≥50 ms · pausa máxima ' +
            Math.round(longest) + ' ms · ' + changes + ' tandas de cambios en el modal.');
    };
    frame = requestAnimationFrame(sample);
    const timer = setTimeout(finish, 10000);
    document.addEventListener('visibilitychange', finish);
    s.signal.addEventListener('abort', finish, { once:true });
}
