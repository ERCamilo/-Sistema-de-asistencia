const size = bytes => bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KiB'
    : (bytes / 1048576).toLocaleString('es-DO', { maximumFractionDigits: 2 }) + ' MiB';

function download(blob, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function openBackupLibrary({ store, account, current, owner, observe, prepare, restore }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'backup-library';
    dialog.setAttribute('aria-labelledby', 'backup-title');
    dialog.innerHTML = `
        <div class="backup-row"><h2 id="backup-title">Copias privadas</h2>
            <button class="btn btn-secondary" type="button" data-close>Cerrar</button></div>
        <strong data-account></strong>
        <p>Supabase guarda el mismo JSON que descargas en este equipo. Incluye todas las obras del archivo, con salarios, préstamos y el historial de asistencia disponible en el equipo. Si faltan días, sincronízalos antes de guardar. Cada copia es privada y se conserva por separado de Mini y Revisiones. Máximo 32 MiB por archivo.</p>
        <button class="btn btn-primary" type="button" data-prepare>Preparar nueva copia</button>
        <div data-preview></div>
        <p role="status" aria-live="polite"></p>
        <div class="backup-row"><strong>Copias guardadas</strong><button class="btn btn-secondary" data-refresh type="button">Actualizar</button></div>
        <div data-list></div>`;
    const find = selector => dialog.querySelector(selector);
    const status = find('[role=status]');
    const preview = find('[data-preview]');
    const list = find('[data-list]');
    const valid = () => dialog.open && current();
    let busy = false;
    const checkOwner = () => {
        if (!valid() || !owner()) throw new Error('Verifica que la cuenta sea la propietaria de los datos de este dispositivo.');
    };
    function button(parent, label, action) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-secondary';
        b.textContent = label;
        b.onclick = () => run(action);
        parent.appendChild(b);
    }
    async function run(task) {
        if (!valid() || busy) return;
        busy = true;
        const toggle = flag => dialog.querySelectorAll('button:not([data-close])').forEach(b => { b.disabled = flag; });
        toggle(true);
        status.textContent = 'Procesando…';
        try {
            const message = await task();
            if (valid()) status.textContent = message || '';
        } catch (error) {
            if (valid()) status.textContent = error?.name === 'Error' ? error.message :
                'No se pudo completar la operación. Comprueba la conexión o usa la descarga local.';
        } finally {
            busy = false;
            toggle(false);
        }
    }
    async function page(offset = 0) {
        const { items, more } = await store.list(offset);
        if (!valid()) return;
        list.replaceChildren();
        if (!items.length) list.textContent = 'No hay copias en esta página.';
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'backup-row';
            const title = document.createElement('span');
            title.textContent = item.date.toLocaleString('es-DO') + ' · ' + size(item.size);
            row.appendChild(title);
            const file = async () => new File([await store.read(item.name)], 'backup-' + item.date.getTime() + '.json',
                { type: 'application/json' });
            button(row, 'Descargar', async () => {
                const f = await file();
                if (valid()) download(f, f.name);
                return 'Descarga iniciada.';
            });
            button(row, 'Restaurar…', async () => {
                checkOwner();
                const f = await file();
                if (!valid()) return;
                checkOwner();
                dialog.close();
                restore(f); // existing inspection, confirmation and project reconciliation
            });
            list.appendChild(row);
        }
        if (offset) button(list, 'Anteriores', () => page(offset - 20));
        if (more) button(list, 'Más copias', () => page(offset + 20));
    }
    find('[data-account]').textContent = account || 'Cuenta de Google';
    find('[data-close]').onclick = () => dialog.close();
    find('[data-refresh]').onclick = () => run(page);
    find('[data-prepare]').onclick = () => run(async () => {
        preview.replaceChildren();
        checkOwner();
        const { filename, blob, coverage } = await prepare();
        if (!valid()) return;
        checkOwner();
        const details = document.createElement('p');
        details.textContent = filename + ' · ' + size(blob.size) + '. ' +
            (coverage?.mode === 'verified-complete' ? 'Caja chica verificada.' :
                'Caja chica solo incluye la información disponible en este equipo. Puede faltar información remota.');
        preview.appendChild(details);
        button(preview, 'Descargar JSON', () => download(blob, filename));
        button(preview, 'Guardar en Supabase', async () => {
            checkOwner();
            await store.save(blob);
            if (!valid()) return;
            preview.replaceChildren();
            try { await page(); } catch { return 'Copia guardada. Actualiza la lista para verla.'; }
            return 'Copia guardada en Supabase. El archivo coincide con el original.';
        });
    });
    document.body.appendChild(dialog);
    dialog.showModal();
    const stop = observe(() => { if (!current()) dialog.close(); });
    dialog.addEventListener('close', () => { stop(); dialog.remove(); }, { once: true });
    run(page);
    return dialog;
}
