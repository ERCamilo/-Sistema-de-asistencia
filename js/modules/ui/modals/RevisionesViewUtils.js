import { html, unsafeHtml } from '../../utils/SafeHtml.js';
import { renderPositionIconSvg, resolvePositionIcon, safePositionColor } from '../../features/employees/PositionVisuals.js';
import { validDate } from '../../features/attendance/RevisionesImportService.js';

const id = row => String(row.id);

const hours = record => duration(record.hoursWorked) + (record.overtimeHours ? ' + ' + duration(record.overtimeHours) + ' extra' : '');
const formatDay = value => validDate(value) ? value.split('-').reverse().join('/') : 'Fecha no válida';
const disabled = condition => condition ? 'disabled' : '';
const employeeName = item => '#' + (item.employee?.number || item.day.number || '—') + ' · ' +
    (item.employee?.name || item.day.name || 'Ficha sin vincular');

const decimal = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
function duration(value) {
    if (!Number.isFinite(value)) return 'Sin dato';
    const minutes = Math.round(value * 60);
    const time = [Math.floor(minutes / 60) + ' h', minutes % 60 ? (minutes % 60) + ' min' : ''].filter(Boolean);
    return value % 1 ? time.join(' ') + ' (' + decimal.format(value) + ' h)' : time[0];
}
function jobLabel(job) {
    const svg = renderPositionIconSvg(resolvePositionIcon(job), { size: 22 });
    return html`<span class="rv-job-icon" data-rv-color="${jobColor(job)}">${unsafeHtml(svg, 'SVG del catálogo fijo de puestos')}</span>${job.name}`;
}


export { id, hours, formatDay, disabled, employeeName, decimal, duration, jobLabel };

export function jobIcon(job, size = 22) {
    return unsafeHtml(renderPositionIconSvg(resolvePositionIcon(job), { size }), 'SVG del catálogo fijo de puestos');
}

export function jobColor(job) {
    return safePositionColor(job.color);
}

export function pencil() {
    return html`<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
        stroke-linejoin="round"><path d="M4 15 17 2l5 5L9 20l-6 1zM14 5l5 5"/></svg>`;
}

// Aplicar solo las variables validadas, sin insertar atributos style en el HTML.
export function applyReviewColors(root) {
    for (const node of root.querySelectorAll('[data-rv-color]')) {
        node.style.setProperty('--job', safePositionColor(node.dataset.rvColor));
    }
    for (const table of root.querySelectorAll('[data-rv-jobs]')) {
        table.style.setProperty('--jobs', String(table.dataset.rvJobs));
    }
}
