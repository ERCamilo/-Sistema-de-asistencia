import './PettyCashDomActions.js';
/**
 * Pantalla nueva de Caja chica (HTML puro): saldo, acciones, filtros por estado,
 * interruptor «primero en revisión», tarjetas de gastos y columna del editor.
 *
 * Los bloques que ya existían (formularios, búsqueda, avisos de lote…) se
 * reciben listos en `slots`; aquí solo se organiza lo nuevo.
 * Probado en js/tests/PettyCashScreen.test.js.
 */
import { receiptDate, datesConflict } from './PettyCashDates.js';
import { RECEIPT_STATES, groupReviewFirst, groupByNcfType } from './PettyCashReceiptReview.js';
import { formatPettyCashDate, receiptBackupState } from './PettyCashPresentation.js';
import { formatPettyCashRecordNumber } from './PettyCashRecordNumber.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rd = (n) => 'RD$ ' + (Number(n) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rdSigned = (n) => {
    const v = Number(n) || 0;
    return v < 0 ? '− ' + rd(Math.abs(v)) : rd(v);
};

const FILTERS = Object.freeze([['todos', 'Todos'], ['revisar', RECEIPT_STATES.revisar.label], ['respaldo', RECEIPT_STATES.respaldo.label],
    ['consumo', RECEIPT_STATES.consumo.label], ['otra', RECEIPT_STATES.otra.label], ['leida', RECEIPT_STATES.leida.label]]);
const CAMERA_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const TRASH_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>';
const EXCEL_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>';
const FILTER_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4-2v-4L3 5z"/></svg>';
const CHEVRON_ICON = '<svg class="pcn-sec-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

export function balanceCardHTML({ saldo = 0, reposiciones = 0, gastos = 0, reembolso = 0, projectTotal = null } = {}) {
    const used = reposiciones > 0 ? Math.min(100, Math.max(0, Math.round((gastos / reposiciones) * 100))) : (gastos > 0 ? 100 : 0);
    const showProjectTotal = projectTotal !== null && projectTotal !== undefined && Math.abs(Number(projectTotal) - Number(saldo)) > 0.005;
    return `<section class="pcn-balance" data-pcn-balance>
        <div class="pcn-balance-label">Saldo disponible</div>
        <div class="pcn-balance-value" data-pcn-saldo data-negative="${saldo < 0}">${rdSigned(saldo)}</div>
        <div class="pcn-track" data-over="${saldo < 0}" role="progressbar" aria-label="Porcentaje del fondo gastado" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used}"><span data-pcn-spent-bar style="width:${used}%"></span></div>
        <div class="pcn-balance-foot"><span>Fondo ${rd(reposiciones)}</span><span>Gastado ${rd(gastos)}</span></div>
        ${reembolso > 0 ? `<div class="pcn-balance-refund">Por reembolsar ${rd(reembolso)}</div>` : ''}
        ${showProjectTotal ? `<div class="pcn-balance-project" data-pcn-project-total data-negative="${projectTotal < 0}"><span>Saldo total del proyecto</span><b>${rdSigned(projectTotal)}</b></div>` : ''}
    </section>`;
}

export function movementCardHTML({ movement: m, key, duplicate }, { cerrada = false, selected = false } = {}) {
    const isGasto = m.type === 'gasto';
    const title = isGasto ? (m.paidTo || m.description || 'Gasto') : (m.description || 'Reposición');
    const state = isGasto ? RECEIPT_STATES[key] : null;
    const unsent = isGasto && receiptBackupState(m)?.state === 'pending';
    const meta = [formatPettyCashDate(receiptDate(m)), isGasto ? m.category : 'Reposición'].filter(Boolean).map(esc).join(' · ');
    const dupLabel = duplicate?.confidence === 'exact' ? 'Coincide con' : 'Se parece a';
    return `<article class="pcn-card" data-pcn-card="${esc(m.id)}" data-selected="${!!selected}">
        <button type="button" class="pcn-card-open" data-app-fn="pcOpenMovement" data-arg="${esc(m.id)}" title="Ver / editar detalle">
            <span class="pcn-card-main">
                <span class="pcn-card-title"><span class="pcn-card-num">${esc(formatPettyCashRecordNumber(m.recordNumber))}</span> ${esc(title)}</span>
                <span class="pcn-card-meta">${meta}${isGasto && datesConflict(m) ? ' · <span class="pcn-twodates" data-pcn-twodates title="Tiene dos fechas distintas: ábrela para elegir la correcta">2 fechas</span>' : ''}${unsent ? ' · <span class="pcn-unsent">Por subir</span>' : ''}</span>
            </span>
            <span class="pcn-card-side">
                <span class="pcn-card-amount" data-kind="${isGasto ? 'gasto' : 'reposicion'}">${isGasto ? '−' : '+'} ${rd(m.amount)}</span>
                ${state ? `<span class="pcn-state" data-pcn-state="${key}"><span class="pcn-dot" style="background:${state.color}"></span>${state.label}</span>` : ''}
            </span>
        </button>
        ${duplicate ? `<button type="button" class="pcn-dup" data-app-fn="pcOpenDuplicateReference" data-arg="${esc(duplicate.referenceId)}" data-app-stop="1" title="${esc(duplicate.reason)}. Abrir registro de referencia.">⚠ ${dupLabel} ${esc(formatPettyCashRecordNumber(duplicate.referenceNumber))} · ${esc(duplicate.referencePeriodLabel)}</button>` : ''}
        ${cerrada ? '' : `<button type="button" class="pcn-del" data-app-fn="pcDeleteMovement" data-arg="${esc(m.id)}" data-app-stop="1" aria-label="Eliminar ${esc(formatPettyCashRecordNumber(m.recordNumber))} ${esc(title)}" title="Eliminar ${esc(title)}">${TRASH_ICON}</button>`}
    </article>`;
}

/**
 * @param {object} model
 * @param {{label:string, cerrada:boolean}} model.period
 * @param {{saldo:number, reposiciones:number, gastos:number, reembolso:number}} model.summary
 * @param {'camera'|'native'} model.cameraMode  cámara nueva o la del sistema
 * @param {{movement:object, key:string, duplicate:object|null}[]} model.items  ya ordenados y filtrados
 * @param {object} model.counts  conteos por filtro
 */
export function screenHTML(model) {
    const { period, summary, cameraMode, items, counts, filter, reviewFirst, selectedId, editing, editorHTML, slots = {}, hasMore, moreLabel, collapsedGroups = {} } = model;
    const cerrada = !!period?.cerrada;
    const isCollapsed = (id) => !!collapsedGroups?.[id];
    const cta = cameraMode === 'native'
        ? `<label class="pcn-cta" data-pcn-cta>${CAMERA_ICON} Tomar foto<input class="pcn-sr-only" type="file" accept="image/*" capture="environment" data-ui-change="pcCameraBatchPhoto"></label>`
        : `<button type="button" class="pcn-cta" data-pcn-cta data-app-fn="pcOpenCamera">${CAMERA_ICON} Tomar foto</button>`;
    const registerMenu = `<details class="pcn-menu pcn-menu--register" data-pcn-actions>
        <summary class="pcn-ghost pcn-menu-btn" aria-label="Otras formas de registrar">+ Registrar ▾</summary>
        <div class="pcn-menu-pop" role="menu">
            <button type="button" class="pcn-menu-item" data-app-fn="pcOpenForm" data-arg="gasto">Gasto manual</button>
            <button type="button" class="pcn-menu-item" data-app-fn="pcOpenForm" data-arg="reposicion">Reposición</button>
            <div class="pcn-menu-sep" role="separator"></div>
            <button type="button" class="pcn-menu-item" data-app-fn="pcOpenReceiptSourcePicker">Subir archivo / PDF</button>
        </div>
    </details>`;
    const excelBtn = `<button type="button" class="pcn-ghost pcn-excel-btn" data-app-fn="pcExportExcel" aria-label="Exportar a Excel" title="Exportar periodo a Excel">${EXCEL_ICON}<span>Excel</span></button>`;
    const groups = groupReviewFirst(items, { first: reviewFirst, filter });
    const hasOtherAttention = (Number(counts?.respaldo) || 0) + (Number(counts?.otra) || 0) > 0;
    const renderCards = (arr) => `<div class="pcn-cards">${arr.map((it) => movementCardHTML(it, { cerrada, selected: it.movement.id === selectedId })).join('')}</div>`;
    const list = groups.length
        ? groups.map((g) => {
            const secHint = g.id === 'review' && hasOtherAttention ? ' <small class="pcn-sec-hint">atención</small>' : '';
            const collapsed = g.title ? isCollapsed(g.id) : false;
            const header = g.title
                ? `<button type="button" class="pcn-sec pcn-sec-toggle" data-pcn-section="${g.id}" data-app-fn="pcToggleGroup" data-arg="${g.id}" aria-expanded="${!collapsed}"><span>${g.title}${secHint}</span><span class="pcn-sec-right"><b>${g.items.length}</b>${CHEVRON_ICON}</span></button>`
                : '';
            if (collapsed) return header;
            if (g.id === 'rest') {
                const subGroups = groupByNcfType(g.items);
                if (subGroups.length > 1 || (subGroups.length === 1 && subGroups[0].id !== 'ncf-otros')) {
                    const subHTML = subGroups.map((sg) => {
                        const subCollapsed = isCollapsed(sg.id);
                        return `<div class="pcn-subsec" data-pcn-subsec="${sg.id}">
                            <button type="button" class="pcn-subsec-toggle" data-app-fn="pcToggleGroup" data-arg="${sg.id}" aria-expanded="${!subCollapsed}">
                                <span>${esc(sg.title)}</span>
                                <span class="pcn-sec-right"><b>${sg.items.length}</b>${CHEVRON_ICON}</span>
                            </button>
                            ${subCollapsed ? '' : renderCards(sg.items)}
                        </div>`;
                    }).join('');
                    return `${header}<div class="pcn-subgroups">${subHTML}</div>`;
                }
            }
            return `${header}${renderCards(g.items)}`;
        }).join('')
        : `<div class="pcn-empty" data-pcn-empty>${filter !== 'todos' ? 'No hay registros con ese estado.' : 'Sin movimientos aún.'}</div>`;
    const pendingCount = (Number(counts?.revisar) || 0) + (Number(counts?.respaldo) || 0) + (Number(counts?.otra) || 0);
    const readyCount = (Number(counts?.leida) || 0) + (Number(counts?.consumo) || 0);
    const filterActiveCount = (filter && filter !== 'todos' ? 1 : 0);
    const filtersMenu = `<details class="pcn-menu pcn-menu--filters" data-pcn-filters-menu>
        <summary class="pcn-ghost pcn-menu-btn pcn-filters-btn" aria-label="Filtros y vista" title="Filtros de estado">${FILTER_ICON}<span>Filtros${filterActiveCount ? ` · ${filterActiveCount}` : ''}</span></summary>
        <div class="pcn-menu-pop pcn-filters-pop" role="group" aria-label="Filtros de estado">
            <button type="button" class="pcn-switch" data-pcn-review-first role="switch" aria-checked="${!!reviewFirst}" data-app-fn="pcToggleReviewFirst">
                <span class="pcn-switch-track"><i></i></span>Primero en revisión
            </button>
            <div class="pcn-menu-sep" role="separator"></div>
            <div class="pcn-filters">${FILTERS.map(([k, label]) =>
                `<button type="button" class="pcn-filter" data-pcn-filter data-app-fn="pcFilterState" data-arg="${k}" aria-pressed="${k === filter}">${label} <b>${counts?.[k] ?? 0}</b></button>`).join('')}</div>
        </div>
    </details>`;
    const inboxSummary = `<div class="pcn-inbox-summary" data-pcn-inbox-summary>
        <span class="pcn-inbox-stat" data-tone="${pendingCount > 0 ? 'warn' : 'ok'}"><b>${pendingCount}</b> Por atender</span>
        <span class="pcn-inbox-stat"><b>${readyCount}</b> Listas</span>
        <span class="pcn-inbox-stat"><b>${Number(counts?.todos) || 0}</b> Todas</span>
    </div>`;
    const emptyPane = `<aside class="pcn-side pcn-side--empty" data-pcn-side-empty aria-label="Detalle del registro">
        <div class="pcn-empty-pane">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/></svg>
            <strong>Selecciona un registro</strong>
            <p>${pendingCount > 0 ? `Tienes <b>${pendingCount}</b> ${pendingCount === 1 ? 'registro pendiente' : 'registros pendientes'} por atender.` : 'Elige un movimiento de la lista para ver su factura y editar sus datos.'}</p>
        </div>
    </aside>`;
    return `<div class="pcn-screen" data-pcn-screen data-editing="${!!editing}">
        <header class="pcn-deck" data-pcn-deck>
            <div class="pcn-deck-top">
                <div class="pcn-deck-selectors">${slots.top || ''}</div>
                <div class="pcn-deck-actions">
                    ${cerrada ? '' : `${cta}${registerMenu}`}
                    ${excelBtn}
                </div>
            </div>
            ${balanceCardHTML(summary)}
        </header>
        <div class="pcn-work" data-pcn-work>
            <div class="pcn-main pcn-list-pane">
                ${slots.before || ''}
                <div class="pcn-inbox-sticky" data-pcn-inbox-sticky>
                    <div class="pcn-inbox-bar">
                        ${slots.search || ''}
                        ${filtersMenu}
                    </div>
                    <div class="pcn-inbox-sort-row">${slots.sort || ''}</div>
                    ${inboxSummary}
                </div>
                ${list}
                ${hasMore ? `<div class="pcn-more"><button type="button" class="pcn-ghost" data-app-fn="pcLoadMoreMovements">${esc(moreLabel)}</button></div>` : ''}
                ${slots.after || ''}
            </div>
            ${editing ? `<div class="pcn-backdrop" data-pcn-backdrop data-app-fn="pcCancelMovementEdit" aria-hidden="true"></div>
            <aside class="pcn-side" data-pcn-side role="dialog" aria-modal="true" aria-label="Editor de registro">${editorHTML || ''}</aside>` : emptyPane}
        </div>
    </div>`;
}
