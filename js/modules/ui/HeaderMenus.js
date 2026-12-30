import { escapeAttr, escapeHTML } from '../utils/Sanitize.js';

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

// Las lecturas pertenecen a la cuenta y obra activas, nunca resuelven incidencias.
let sources = {};
let scope, loanItems = [], timer, generation = 0;
const read = new Set();
const priorities = { urgent:'Urgente', review:'Por revisar', info:'Información' };
const symbols = {
    urgent:'M12 5v9 M12 18h.1',
    review:'M3 11a9 9 0 1 1 1 6 M3 5v6h6 M12 7v5l3 2',
    info:'m5 12 4 4 10-10'
};

export function connectHeaderNotices(options) {
    sources = options;
    refreshNotices();
}

export function refreshNotices() {
    const next = sources.scope?.();
    if (scope !== next) {
        scope = next;
        read.clear();
        loanItems = [];
        document.querySelector('.sa-notifications[open]')?.close();
    }
    updateBell(document.querySelector('.sa-obra'));
}

export function refreshLoanNotices() {
    refreshNotices();
    clearTimeout(timer);
    const token = ++generation, current = scope;
    if (!sources.loans) return;
    // El cálculo de cartera nunca forma parte del render síncrono del encabezado.
    timer = setTimeout(async () => {
        try {
            const rows = await sources.loans();
            if (token !== generation || current !== sources.scope?.()) return;
            loanItems = rows;
            refreshNotices();
        } catch (error) {
            if (token !== generation || current !== sources.scope?.()) return;
            loanItems = [{key:'unavailable', title:'No se pudo revisar la cartera', sub:'Volver a intentar'}];
            refreshNotices();
            console.warn('No se pudieron consultar los avisos de préstamos.', error);
        }
    }, 250);
}

function signals(header) {
    const alerts = window._systemAlerts;
    const entries = [];
    function add(id, level, type, title, text, action) {
        entries.push({id:id+':'+title, level, type, title, text, action});
    }
    const badge = header.querySelector('[data-role="sync-badge"]');
    const pending = header.querySelector('[data-p2p-header-badge]:not([hidden])')?.textContent;
    const model = sources.reconciliation?.();
    if (model?.enabled) {
        if (model.diagnosticReadErrors?.length) add('read','urgent','Integración','No se pudo completar la revisión de datos','Vuelve a comprobar los datos de las obras.', 'data-app-fn="openProjectReconciliation"');
        const n = model.totalPendingCount;
        if (n > 0) add('assignment','review','Integración',n === model.pendingEmployeeCount ?
            (n === 1 ? 'Empleado pendiente de asignación' : 'Empleados pendientes de asignación') :
            'Datos pendientes de asignación', 'Revisa la obra de los datos pendientes.','data-app-fn="openProjectReconciliation"');
        if (n > 0) {
            const row = entries.at(-1);
            row.id += ':' + n;
            row.link = 'Revisar ' + n + (n === 1 ? ' problema' : ' problemas');
        }
    }
    if (badge?.dataset.state === 'error') add('sync','urgent','Sincronización','Error de sincronización','Revisa la conexión con la nube.', 'data-app-fn="openSyncCenterModal"');
    if (alerts?.shouldShowDuplicateAlert?.()) add('employees','urgent','Personal','Fichas duplicadas · '+alerts.currentConflicts,'Compara los registros antes de unificarlos.', 'data-alerts-action="show-resolution-dialog"');
    if (alerts?.renderProjectAlertButton?.()) add('projects','review','Obras','Posibles obras repetidas · '+alerts.projectPairs,'Comprueba si corresponden a la misma obra.', 'data-alerts-action="show-project-duplicates"');
    if (pending) add('mini','review','Mini','Revisiones pendientes · '+pending,'Abre las transferencias para revisar los registros.', 'data-header-action="open-p2p-transfer"');
    if (['paused','offline','warning','pending'].includes(badge?.dataset.state)) add('connection','review','Sincronización',badge.title || 'Revisar sincronización','Consulta el estado de la cuenta.', 'data-app-fn="openSyncCenterModal"');
    for (const item of loanItems) {
        add('loan-'+item.key, ['dup','risk'].includes(item.key)?'urgent':'review','Préstamos',item.title,item.sub,'data-loan-notice="'+escapeAttr(item.key)+'"');
    }
    const version = sources.version?.();
    if (version) add('release','info','Actualización','Versión '+version+' disponible','Consulta las novedades y elige cuándo actualizar.', 'data-app-fn="openAvailableRelease"');
    return entries.sort((a,b)=>Object.keys(priorities).indexOf(a.level)-Object.keys(priorities).indexOf(b.level));
}

function updateBell(header) {
    const button = header?.querySelector('.sa-bell');
    if (!button) return;
    const items = signals(header);
    const active = new Set(items.map(item=>item.id));
    for (const id of read) if (!active.has(id)) read.delete(id);
    const unread = items.filter(item=>!read.has(item.id));
    const level = unread[0]?.level || 'info';
    const count = unread.length;
    button.dataset.level = level;
    const counter = button.querySelector('span');
    if (counter && counter.textContent !== String(count || '')) counter.textContent = count || '';
    button.title = 'Notificaciones · '+(count ? count+' sin leer · '+priorities[level] : 'Al día');
    button.setAttribute('aria-label',button.title);
    const dialog = document.querySelector('.sa-notifications[open]');
    if (dialog) paint(dialog, items);
}

function paint(dialog,items) {
    const body = dialog.querySelector('.sa-inbox');
    const signature = JSON.stringify(items);
    if (!body) return;
    const count = items.filter(item=>!read.has(item.id)).length;
    if (body.signature === signature) {
        const tools = body.querySelector('.sa-inbox-tools');
        const status = count ? count+' sin leer' : 'Estás al día';
        if (tools.firstChild.textContent !== status) tools.firstChild.textContent = status;
        const all = tools.querySelector('button');
        if (all) all.textContent = count ? 'Marcar todas como leídas' : 'Marcar todas como no leídas';
        for (const button of body.querySelectorAll('[data-read]')) {
            const item = items[Number(button.dataset.read)];
            const seen = read.has(item.id);
            button.closest('article').classList.toggle('is-read',seen);
            button.textContent = seen ? 'Marcar como no leída' : 'Marcar como leída';
            button.setAttribute('aria-label',button.textContent+' · '+item.title);
        }
        return;
    }
    body.signature = signature;
    const focused = document.activeElement?.dataset.noticeFocus;
    const scroll = dialog.scrollTop;
    const rows = items.map(({id,level,type,title,text,action,link},i) => `
        <article data-level="${level}" class="${read.has(id)?'is-read':''}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${symbols[level]}"/></svg>
            <div>
                <button type="button" data-notice-focus="go${i}" ${action}>
                    <span>${priorities[level]} · ${type}</span>
                    <strong>${escapeHTML(title)}</strong>
                    <small>${escapeHTML(text || '')}</small>
                    ${link?'<b>'+link+'</b>':''}
                </button>
                <button type="button" data-notice-focus="read${i}" data-read="${i}" aria-label="${read.has(id)?'Marcar como no leída':'Marcar como leída'} · ${escapeAttr(title)}">${read.has(id)?'Marcar como no leída':'Marcar como leída'}</button>
            </div>
        </article>`).join('');
    body.innerHTML = `<div class="sa-inbox-tools"><strong role="status">${count?count+' sin leer':'Estás al día'}</strong>
        ${items.length?'<button type="button" data-notice-focus="all" data-all>'+(count?'Marcar todas como leídas':'Marcar todas como no leídas')+'</button>':''}</div>
        ${rows?'<div class="sa-inbox-list">'+rows+'</div><footer>La campana indica la prioridad más alta entre los avisos sin leer.</footer>':'<p>No hay avisos pendientes.</p>'}`;
    body.onclick = event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-all')) {
            const unread = items.some(item=>!read.has(item.id));
            for (const item of items) unread ? read.add(item.id) : read.delete(item.id);
        } else if (button.hasAttribute('data-read')) {
            const id = items[Number(button.dataset.read)].id;
            if (read.has(id)) read.delete(id);
            else read.add(id);
        } else if (button.hasAttribute('data-loan-notice')) {
            dialog.close();
            const key = button.dataset.loanNotice;
            if (key === 'unavailable') refreshLoanNotices();
            else sources.openLoan(key);
            return;
        } else return;
        refreshNotices();
    };
    if (focused) body.querySelector('[data-notice-focus="'+focused+'"]')?.focus({preventScroll:true});
    dialog.scrollTop = scroll;
}

export function openNotices(_, trigger) {
    const dialog = sheet('Notificaciones','<div class="sa-inbox"></div>',trigger);
    dialog.classList.add('sa-notifications');
    if (window.innerWidth>700) {
        const {right,bottom} = trigger.getBoundingClientRect();
        dialog.style.setProperty('--x',Math.max(12,Math.min(window.innerWidth-420,right-408))+'px');
        dialog.style.setProperty('--y',Math.max(12,Math.min(bottom+10,window.innerHeight-225))+'px');
    }
    updateBell(trigger.closest('.sa-obra'));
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
