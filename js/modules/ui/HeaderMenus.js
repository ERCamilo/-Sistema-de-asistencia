import { escapeHTML } from '../utils/Sanitize.js';

const logoKey = name => 'sa:header-logo:' + encodeURIComponent(name);

export function logoSource(name) {
    try {
        const saved = localStorage.getItem(logoKey(name));
        if (/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(saved)) return saved;
    } catch { /* Almacenamiento desactivado. */ }
    return './icon.svg';
}

function sheet(title, content, trigger) {
    const dialog = document.createElement('dialog');
    dialog.className = 'sa-header-sheet';
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = `<div class="sa-sheet-heading"><h2>${title}</h2>
        <button type="button" aria-label="Cerrar" data-dismiss>×</button></div>${content}`;
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.addEventListener('click', e => {
        if (e.target.closest('[data-dismiss], [data-alerts-action], [data-header-action], [data-app-fn]')) dialog.close();
        if (e.target === dialog) {
            const r = dialog.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
        }
    });
    trigger.focus({preventScroll:true});
    dialog.showModal();
    return dialog;
}

export function editLogo(_, trigger) {
    const name = trigger.dataset.company;
    const dialog = sheet('Logo de la empresa', `
        <img class="sa-logo-preview" alt="" src="${logoSource(name)}">
        <strong>${escapeHTML(name)}</strong>
        <p role="status">PNG, JPG o WebP de hasta 5 MB. Se guarda en este navegador para esta empresa.</p>
        <input type="file" accept="image/png,image/jpeg,image/webp" hidden>
        <button type="button" class="sa-sheet-main">Elegir imagen</button>
        <button type="button" data-reset>Restaurar icono de SA</button>`, trigger);
    const input = dialog.querySelector('input');
    const status = dialog.querySelector('p');
    function save(src) {
        if (!dialog.open) return;
        try {
            if (src) localStorage.setItem(logoKey(name), src);
            else localStorage.removeItem(logoKey(name));
            document.querySelectorAll('.sa-obra .header-logo').forEach(button => {
                if (button.dataset.company === name) button.querySelector('img').src = src || './icon.svg';
            });
            dialog.close();
        } catch { status.textContent = 'No se pudo guardar el logo en este navegador.'; }
    }
    dialog.querySelector('[data-reset]').onclick = () => save('');
    dialog.querySelector('.sa-sheet-main').onclick = () => input.click();
    input.onchange = async () => {
        const file = input.files[0];
        if (!file) return;
        input.value = '';
        if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 5242880) {
            status.textContent = 'Elige un PNG, JPG o WebP de hasta 5 MB.';
            return;
        }
        const url = URL.createObjectURL(file);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
            const canvas = document.createElement('canvas');
            const ratio = Math.min(256/image.width, 256/image.height, 1);
            canvas.width = Math.max(1, Math.round(image.width * ratio));
            canvas.height = Math.max(1, Math.round(image.height * ratio));
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
            save(canvas.toDataURL('image/png'));
        } catch { status.textContent = 'No se pudo leer la imagen.'; }
        finally { URL.revokeObjectURL(url); }
    };
}

export function accountShortcuts() {
    const mini = document.getElementById('header-p2p-indicator');
    return `<div class="sa-shortcuts">
        <button type="button" data-header-action="open-p2p-transfer">
            <img src="./mini-app-icon.svg" alt="" width="24" height="24">
            <span>Mini<small>${escapeHTML(mini?.title || 'Transferencias directas')}</small></span>
        </button>
        <button type="button" data-header-action="export-data">
            <svg class="header-export-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3v12m-5-7 5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>
            </svg>
            <span>Exportar respaldo<small>Descargar, compartir o importar</small></span>
        </button></div>`;
}

function signals(header) {
    const alerts = window._systemAlerts;
    const entries = [];
    const badge = header.querySelector('[data-role="sync-badge"]');
    const pending = header.querySelector('[data-p2p-header-badge]:not([hidden])')?.textContent;
    if (badge?.dataset.state === 'error') entries.push(['urgent','Error de sincronización','data-app-fn="openSyncCenterModal"']);
    if (alerts?.shouldShowDuplicateAlert?.()) entries.push(['urgent','Fichas duplicadas · '+alerts.currentConflicts,'data-alerts-action="show-resolution-dialog"']);
    if (alerts?.renderProjectAlertButton?.()) entries.push(['review','Posibles obras repetidas · '+alerts.projectPairs,'data-alerts-action="show-project-duplicates"']);
    if (pending) entries.push(['review','Mini · Revisiones pendientes: '+pending,'data-header-action="open-p2p-transfer"']);
    if (['paused','offline','warning','pending'].includes(badge?.dataset.state)) entries.push(['review',badge.title || 'Revisar sincronización','data-app-fn="openSyncCenterModal"']);
    if (!entries.length) entries.push(['info','Sin avisos pendientes','']);
    return entries;
}

const priorities = { urgent:'Urgente', review:'Por revisar', info:'Al día' };
// Marcar un aviso como leído nunca descarta el conflicto que lo originó.
const read = new Set();
const key = ([level,text]) => level + ':' + text;
function updateBell(header) {
    const button = header?.querySelector('.sa-bell');
    if (!button) return;
    const items = signals(header);
    const active = new Set(items.map(key));
    for (const id of read) if (!active.has(id)) read.delete(id);
    const unread = items.filter(item => item[0] !== 'info' && !read.has(key(item)));
    const level = unread[0]?.[0] || 'info';
    const count = unread.length;
    button.dataset.level = level;
    const counter = button.querySelector('span');
    if (counter.textContent !== String(count || '')) counter.textContent = count || '';
    button.title = 'Notificaciones · ' + priorities[level] + (count ? ' · '+count : '');
    button.setAttribute('aria-label',button.title);
}

export function openNotices(_, trigger) {
    const header = trigger.closest('.sa-obra');
    const items = signals(header);
    const rows = items.map(([level, text, action], index) => {
        const label = `<small>${priorities[level]}</small>${escapeHTML(text)}`;
        return action ? `<button type="button" data-level="${level}" ${action}>${label}</button>
            <button type="button" data-read="${index}"></button>`
            : `<p data-level="info">${label}</p>`;
    });
    const dialog = sheet('Notificaciones', rows.join(''), trigger);
    for (const button of dialog.querySelectorAll('[data-read]')) {
        const id = key(items[Number(button.dataset.read)]);
        const refresh = () => {
            button.textContent = read.has(id) ? 'Marcar como no leída' : 'Marcar como leída';
        };
        refresh();
        button.onclick = () => {
            if (read.has(id)) read.delete(id);
            else read.add(id);
            refresh();
            updateBell(header);
        };
    }
}


// El indicador de Mini y el de sincronización cambian sin volver a dibujar la app.
if (typeof customElements !== 'undefined' && !customElements.get('sa-alerts')) {
    customElements.define('sa-alerts', class extends HTMLElement {
        connectedCallback() {
            const tools = this.closest('.header-right');
            if (!tools) return;
            this.observer = new MutationObserver(records => {
                if (records.some(record => !this.contains(record.target))) updateBell(this.closest('.sa-obra'));
            });
            this.observer.observe(tools, {
                childList: true, subtree: true, attributes: true,
                attributeFilter: ['hidden', 'data-state', 'data-p2p-state']
            });
            updateBell(this.closest('.sa-obra'));
        }
        disconnectedCallback() { this.observer?.disconnect(); }
    });
}
