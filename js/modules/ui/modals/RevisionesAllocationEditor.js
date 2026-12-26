import { html } from '../../utils/SafeHtml.js';
import { reviewAllocation } from '../../features/attendance/RevisionesImportService.js';
import { evenParts } from '../../features/attendance/RevisionesWorkspace.js';
import { id, hours, formatDay, disabled, employeeName, decimal, jobLabel, jobColor } from './RevisionesViewUtils.js';

function amountField(job, field, label, max, value = 0) {
    const attr = field === 'hours' ? html`data-regular` : html`data-overtime`;
    return html`<label>${label}
        <input type="number" inputmode="decimal" min="0" max="${max}" step="0.01" value="${value}"
            aria-label="${label} de ${job.name}" ${attr} ${disabled(!max)}>
    </label>`;
}

function distribution(jobs, field, caption) {
    return html`<div class="rv-distribution" data-dist="${field}" hidden>
        <div class="sc-split"><small>${caption}</small><small data-distributed></small></div>
        <div class="rv-bar">
            ${jobs.map(job => html`<i style="background:${jobColor(job)}"></i>`)}
            ${jobs.slice(1).map((job, index) => html`<input type="range" min="0" step="0.01" data-boundary="${index}"
                aria-label="${caption} entre ${jobs[index].name} y ${job.name}">`)}
        </div>
    </div>`;
}

export function editorView({ item, manual, previous }) {
    const { jobs, source, record } = item;
    return html`<div class="sc-stack rv-editor" data-editor>
        <div><h3>${manual ? 'Modificar asistencia' : 'Repartir horas'}</h3>
            <strong>${employeeName(item)} · ${formatDay(item.date)}</strong>
            <p>Revisiones · ${hours(source)}</p>
            <small>Usa horas decimales (3.5 = 3 h 30 min). ${manual ?
                'Si cambias el total se guardará una nota. Las extras no pueden superar las autorizadas.' :
                'Reparte exactamente las horas normales y extras recibidas.'}</small>
        </div>
        ${manual ? html`<label class="sc-inline"><input type="checkbox" data-absent ${!record.present ? 'checked' : ''}> Marcar ausencia</label>` : ''}
        <div class="sc-stack" data-parts>
            ${source.present && jobs.length ? html`<div class="sc-inline">
                ${jobs.map(job => html`<button type="button" data-whole="${id(job)}">${jobLabel(job)} · Todo</button>`)}
            </div>` : ''}
            <div class="sc-inline">
                ${jobs.length > 1 && source.present ? html`<button type="button" data-even>Repartir por igual</button>` : ''}
                ${previous ? html`<button type="button" data-copy-parts>Copiar del ${formatDay(previous.date)}</button>` : ''}
            </div>
            ${jobs.length ? jobs.map(job => {
                const part = record.positionHours.find(p => p.positionId === id(job));
                return html`<div class="rv-part" data-part="${id(job)}">
                    <strong class="sc-inline">${jobLabel(job)}</strong>
                    ${amountField(job, 'hours', 'Normales', 24, part?.hours)}
                    ${amountField(job, 'overtimeHours', 'Extras', source.overtimeHours, part?.overtimeHours)}
                </div>`;
            }) : html`<p>Asigna primero un puesto a la ficha en SA para poder cargar horas.</p>`}
            ${jobs.length > 1 ? [distribution(jobs, 'hours', 'Normales'),
                source.overtimeHours ? distribution(jobs, 'overtimeHours', 'Extras') : ''] : ''}
        </div>
        <p role="status" data-balance></p>
        <div class="sc-actions"><button type="button" data-cancel-edit>Cancelar</button>
            <button type="button" class="sc-primary" data-save-edit disabled>Confirmar</button></div>
    </div>`;
}

const round = n => Math.round(n * 100) / 100;
const sum = (parts, field) => round(parts.reduce((n, part) => n + (part[field] || 0), 0));

function updateBars(el, parts) {
    for (const dist of el.querySelectorAll('[data-dist]')) {
        const field = dist.dataset.dist;
        const total = sum(parts, field);
        dist.hidden = !total || parts.some(part => !(part[field] >= 0)) || total > 24;
        if (dist.hidden) continue;
        dist.querySelector('[data-distributed]').textContent = decimal.format(total) + ' h';
        dist.querySelectorAll('i').forEach((segment, i) => {
            segment.style.width = 100 * parts[i][field] / total + '%';
        });
        dist.querySelectorAll('[data-boundary]').forEach((slider, i) => {
            slider.max = total;
            slider.value = sum(parts.slice(0, i + 1), field);
            slider.setAttribute('aria-valuetext', parts[i][field] + ' h / ' + parts[i + 1][field] + ' h');
        });
    }
}

function transfer(slider, rows, parts) {
    const field = slider.closest('[data-dist]').dataset.dist;
    const i = Number(slider.dataset.boundary);
    const combined = round(parts[i][field] + parts[i + 1][field]);
    const left = Math.min(combined, Math.max(0, round(slider.valueAsNumber - sum(parts.slice(0, i), field))));
    const input = field === 'hours' ? '[data-regular]' : '[data-overtime]';
    rows[i].querySelector(input).value = parts[i][field] = left;
    rows[i + 1].querySelector(input).value = parts[i + 1][field] = round(combined - left);
}

function balance(parts, source, manual) {
    if (parts.some(p => !Number.isFinite(p.hours) || !Number.isFinite(p.overtimeHours) || p.hours < 0 || p.overtimeHours < 0)) {
        return 'Completa las horas de cada puesto con valores de cero en adelante.';
    }
    const n = sum(parts, 'hours'), e = sum(parts, 'overtimeHours');
    if (round(n + e) > 24) return 'La jornada supera las 24 horas.';
    if (manual) return e > source.overtimeHours
        ? 'Las extras superan las autorizadas en Revisiones.' : 'Revisa las horas o marca ausencia.';
    const differences = [[round(source.hoursWorked - n), 'normales'], [round(source.overtimeHours - e), 'extra']];
    return differences.filter(([diff]) => diff).map(([diff, name]) =>
        (diff > 0 ? 'Faltan ' : 'Sobran ') + decimal.format(Math.abs(diff)) + ' h ' + name).join(' · ')
        || 'Usa como máximo dos decimales por puesto.';
}

export function readEditor(el, { item, manual }, target) {
    const absent = el.querySelector('[data-absent]')?.checked;
    el.querySelector('[data-parts]').hidden = !!absent;
    const rows = [...el.querySelectorAll('[data-part]')];
    const parts = absent ? [] : rows.map(row => ({
        positionId: row.dataset.part, hours: row.querySelector('[data-regular]').valueAsNumber,
        overtimeHours: row.querySelector('[data-overtime]').valueAsNumber
    }));
    if (!absent && target?.matches('[data-boundary]')) transfer(target, rows, parts);
    updateBars(el, parts);
    const allocation = reviewAllocation(parts, item.jobs, item.source, manual);
    const valid = allocation && (allocation.present || absent);
    const status = el.querySelector('[data-balance]');
    const total = field => decimal.format(sum(parts, field));
    status.classList.toggle('sc-warn', !valid);
    status.textContent = absent ? 'Se guardará una ausencia.' : valid ?
        `${total('hours')} h normales · ${total('overtimeHours')} h extra ✓` : balance(parts, item.source, manual);
    el.querySelector('[data-save-edit]').disabled = !valid;
    return valid ? { action: manual ? 'manual' : 'remote', parts } : null;
}

export function handleEditorAction(el, editor, btn) {
    editor.dirty = true;
    const { jobs, source } = editor.item;
    const normal = evenParts(source.hoursWorked, jobs.length);
    const extra = evenParts(source.overtimeHours, jobs.length);
    el.querySelectorAll('[data-part]').forEach((row, i) => {
        if (btn.hasAttribute('data-whole')) {
            const picked = btn.dataset.whole === row.dataset.part;
            row.querySelector('[data-regular]').value = picked ? source.hoursWorked : 0;
            row.querySelector('[data-overtime]').value = picked ? source.overtimeHours : 0;
            return;
        }
        const previous = editor.previous?.positionHours.find(p => p.positionId === row.dataset.part);
        row.querySelector('[data-regular]').value = btn.hasAttribute('data-even') ? normal[i] : previous?.hours ?? 0;
        row.querySelector('[data-overtime]').value = btn.hasAttribute('data-even') ? extra[i] : previous?.overtimeHours ?? 0;
    });
    readEditor(el, editor);
}
