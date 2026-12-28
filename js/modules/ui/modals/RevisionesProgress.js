import { html } from '../../utils/SafeHtml.js';
import { draftIndex, draftDays, restoreDraft } from '../../services/RevisionesDraftStore.js';
import { validDate } from '../../features/attendance/RevisionesImportService.js';
import { formatDay, disabled } from './RevisionesViewUtils.js';
import { saveStatus } from './RevisionesPanels.js';
import { RevisionesWorkspaceController } from './RevisionesWorkspaceController.js';

const range = s => ({ desde: s.desde, hasta: s.hasta });
const count = days => days.reduce((n, day) => n + day.choices.length, 0);
const currentDays = s => draftDays(s.index, s.choices, s.confirmed);

export async function offerResume(s) {
    if (!s.drafts) return;
    try {
        const saved = await s.drafts.lastRange();
        if (!saved || s.signal.aborted || s.busy || s.plan) return;
        const node = s.modal.element.querySelector('[data-resume-area]');
        if (!node) return;
        s.resume = saved;
        node.innerHTML = String(html`<button type="button" data-resume>
            Retomar borrador · ${formatDay(saved.desde)} – ${formatDay(saved.hasta)}
        </button>`);
    } catch {
        // Una lectura fallida se comunica al consultar, sin impedir la comparación.
    }
}

function restore(s, days) {
    const { choices, confirmed, skipped } = restoreDraft(s.index, s.plan.review, days);
    const previous = confirmed.size;
    s.choices = choices;
    s.confirmed = confirmed;
    s.work.byDay = days.some(d => d.confirmed);
    s._plan();
    const rejected = skipped + previous - s.confirmed.size;
    s.resumeMessage = rejected ? 'Cambió la información. Revisa de nuevo las decisiones o confirmaciones descartadas (' + rejected + ').' : '';
    return choices.size + s.confirmed.size;
}

export async function loadProgress(s) {
    if (!s.drafts) return;
    try {
        const days = await s.drafts.read(range(s));
        if (s.signal.aborted) return;
        if (days.length && days.every(d => !!d.combine === !!days[0].combine) && s.combineExtras !== !!days[0].combine) {
            s.combineExtras = !!days[0].combine;
            s._plan();
        }
        const index = await draftIndex(s.rows, s.hash, s.combineExtras, s.signal);
        if (s.signal.aborted) return;
        s.assertCurrent();
        s.index = index;
        const n = days.length ? restore(s, days) : 0;
        s.saveMessage = n ? 'Borrador recuperado en este equipo' : 'Guardado automático local';
    } catch {
        s.saveMessage = 'Sin guardado local. Vuelve a consultar para reintentar.';
    }
}

function updateStatus(s) {
    const target = s.modal.element.querySelector('[data-save-status]');
    if (target) target.innerHTML = String(saveStatus(s));
}

export async function persistProgress(s) {
    if (!s.index) return;
    const ticket = s.saveTicket = {};
    s.saveFailed = false;
    s.saveMessage = 'Guardando…';
    updateStatus(s);
    try {
        await s.drafts.save(range(s), currentDays(s), s.combineExtras);
        if (ticket !== s.saveTicket || s.signal.aborted) return;
        s.saveMessage = 'Guardado en este equipo';
    } catch (error) {
        if (ticket !== s.saveTicket || s.signal.aborted) return;
        s.saveFailed = true;
        s.saveMessage = error?.message?.includes('otra pestaña') ? error.message : 'No se guardó el progreso en este equipo.';
    }
    updateStatus(s);
}

export function draftView(s) {
    if (!s.index) return html`<p>Vuelve a consultar cuando el almacenamiento local esté disponible.</p>`;
    const local = currentDays(s), snapshot = s.remoteDraft;
    const own = count(local), done = s.confirmed.size;
    const valid = snapshot && restoreDraft(s.index, s.plan.review, snapshot.days);
    const action = s.cloudAction;
    const warning = {
        upload: 'Se reemplazará tu borrador de Supabase para estas fechas.',
        remove: 'Se eliminará tu copia de Supabase para estas fechas. El borrador de este equipo se conservará.',
        download: 'Se reemplazarán las decisiones locales de estas fechas. Se descartarán las que ya no coincidan y se reiniciará el historial.'
    };
    return html`<div class="sc-stack">
        <h3>Borrador de la conciliación</h3>
        <p>Las decisiones y los días confirmados se guardan en este navegador por cuenta y obra. Vuelve a consultar las fechas para continuar.</p>
        <div class="sc-day">
            <strong>Este equipo</strong>
            <p>Decisiones · ${own} &nbsp; Días confirmados · ${done}</p>
            <small>${formatDay(s.desde)} – ${formatDay(s.hasta)}</small>
        </div>
        <div class="sc-day">
            <strong>Mi copia en Supabase</strong>
            <small>Guarda o recupera tu selección en otro equipo. Se envían las decisiones, los identificadores de puestos, las horas editadas y referencias de comprobación. Los sueldos y las notas quedan fuera de la copia.</small>
            ${s.cloudMessage ? html`<div role="status" class="sc-notice ${s.cloudError ? 'sc-warn' : 'sc-ok'}">${s.cloudMessage}</div>` : ''}
            ${snapshot ? html`<p>Decisiones · ${count(snapshot.days)} &nbsp; Días confirmados · ${snapshot.days.filter(d => d.confirmed).length}</p>` : ''}
            ${valid?.skipped ? html`<small>Hay ${valid.skipped} decisiones o confirmaciones que ya no coinciden con la consulta.</small>` : ''}
            ${action ? html`<p class="sc-notice sc-warn">${warning[action]}
                Tu asistencia en SA seguirá intacta.</p>
                <div class="sc-inline"><button type="button" data-cloud="cancel">Cancelar</button>
                    <button type="button" class="sc-primary" data-cloud="accept">${action === 'remove' ? 'Eliminar copia' : 'Confirmar reemplazo'}</button></div>`
            : html`<div class="sc-inline"><button type="button" data-cloud="read">Consultar Supabase</button>
                ${snapshot ? html`<button type="button" data-cloud="upload" ${disabled(!local.length)}>Guardar en Supabase</button>
                <button type="button" data-cloud="download" ${disabled(!valid.choices.size && !valid.confirmed.size)}>Recuperar copia</button>
                <button type="button" data-cloud="remove" class="sc-text" ${disabled(!snapshot.days.length)}>Eliminar copia</button>` : ''}</div>`}
        </div>
    </div>`;
}

async function exchange(s, action) {
    s.assertCurrent();
    const target = s.project.sa_project_id;
    const data = await s.client.reviewDraft({ saProjectId: target, origenSaId: s.origin,
        ...range(s), signal: s.signal, ...(['upload','remove'].includes(action)
            ? { version: s.remoteDraft.version, days: action === 'remove' ? [] : currentDays(s) } : {}) });
    s.assertCurrent();
    if (data?.saProjectId !== target || data.origenSaId !== s.origin || data.desde !== s.desde || data.hasta !== s.hasta ||
        typeof data.version !== 'string' || !/^[a-f0-9]{64}$/.test(data.version) || !Array.isArray(data.days) ||
        new Set(data.days.map(d => d?.date)).size !== data.days.length ||
        data.days.some(d => !validDate(d?.date) || d.date < s.desde || d.date > s.hasta || !Array.isArray(d.choices))) {
        throw new Error('No se pudo comprobar el borrador remoto.');
    }
    return data;
}

export async function cloudProgress(s, action) {
    if (!s.index || s.busy) return;
    const confirm = action === 'accept' && s.cloudAction;
    s.cloudAction = null;
    s.cloudError = false;
    s.cloudMessage = '';
    if (!confirm && action !== 'read') {
        if (s.remoteDraft && ['upload','download','remove'].includes(action)) s.cloudAction = action;
        s._render(null, true);
        return;
    }
    s.busy = 'Comprobando tu borrador…';
    s._render();
    try {
        const snapshot = await exchange(s, confirm);
        if (s.signal.aborted) return;
        if (confirm === 'download') {
            if (snapshot.version !== s.remoteDraft.version) {
                throw new Error('El borrador de Supabase cambió. Vuelve a consultarlo antes de recuperarlo.');
            }
            const previous = { choices: s.choices, confirmed: s.confirmed, work: s.work, resumeMessage: s.resumeMessage };
            s.work = new RevisionesWorkspaceController(s);
            s.work.view = 'draft';
            try {
                if (!restore(s, snapshot.days)) throw new Error('La copia ya no coincide con las jornadas consultadas.');
                await persistProgress(s);
                if (s.saveFailed) throw new Error('No se pudo guardar la copia local. Se conservan tus decisiones anteriores.');
            } catch (error) {
                if (s.signal.aborted) return;
                Object.assign(s, previous);
                s._plan();
                throw error;
            }
            s.cloudMessage = 'Copia recuperada. Revisa las jornadas antes de importar.';
        } else if (confirm) s.cloudMessage = confirm === 'remove' ? 'Copia eliminada de Supabase.' : 'Copia guardada en Supabase.';
        if (!s.signal.aborted) s.remoteDraft = snapshot;
    } catch (error) {
        s.remoteDraft = null;
        s.cloudError = true;
        s.cloudMessage = error?.code === 'ACCION_DESCONOCIDA'
            ? 'La sincronización todavía no está disponible en este servidor. Puedes seguir trabajando en este equipo.'
            : error.message || 'No se pudo comprobar la copia en Supabase.';
    } finally {
        s.busy = '';
        s._render();
    }
}
