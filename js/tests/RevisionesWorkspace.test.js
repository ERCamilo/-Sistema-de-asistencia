import { TextEncoder } from 'node:util';
import { webcrypto } from 'node:crypto';
import { RevisionesImportModal } from '../modules/ui/modals/RevisionesImportModal.js';
import { estimatePay, evenParts, suggestPosition } from '../modules/features/attendance/RevisionesWorkspace.js';
import { cloudProgress } from '../modules/ui/modals/RevisionesProgress.js';
import { RevisionesDraftStore } from '../modules/services/RevisionesDraftStore.js';

globalThis.TextEncoder = TextEncoder;
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const d = n => '2026-09-0' + n;
const key = n => 'a-' + d(n);
const find = selector => document.querySelector(selector);
const click = selector => find(selector).click();
const copy = x => JSON.parse(JSON.stringify(x));
const tab = name => click('[data-rv-view="' + name + '"]');
const cell = (n, job) => click('[data-cell="' + key(n) + '"][data-job="' + job + '"]');
const confirm = n => click('[data-confirm-day="' + d(n) + '"]');
let modal;
afterEach(() => { modal?.close(); document.body.innerHTML = ''; });

function database() {
    const records = new Map();
    return { records, get: async (_, k) => records.get(k), atomicMutate: jest.fn(async (_, k, mutate) => {
        const { value } = mutate(records.get(k));
        records.set(k, copy(value));
        return value;
    }) };
}

function fixture() {
    const project = { sa_project_id: 'target', nombre: 'Obra de prueba', origenes: ['origin'], rol: 'admin' };
    const local = {
        employees: [{ id: 'a', name: 'María Sol', number: '007', positions: ['p','q'], positionSalaries: { p: 150 } }],
        positions: [{ id:'p', name:'Ayudante', hourlyRate:110 }, { id:'q', name:'Plomero', hourlyRate:250 }],
        localClosures: [], attendance: {}, leaders: [], settings: { regularHoursPerDay:8, overtimeFactor:1.5, holidays:[] }
    };
    const response = { saProjectId: 'target', desde: d(1), hasta: d(7), huella: 'h1', cierres: [],
        dias: [1,2,3].map(n => ({ saEmployeeId:'b', origenEmployeeId:'a', estado:'verificado', fecha:d(n),
            horasNormales:8, horasExtraAutorizadas:n === 2 ? 1 : 0, nota:'Nota reservada', decididoEn:'2026-09-04T18:00:00Z' })) };
    const api = { me: async () => ({ proyectos:[project] }),
        pullConfirmedDays: jest.fn(async ({desde, hasta}) => copy({ ...response, desde, hasta,
            dias:response.dias.filter(day => day.fecha >= desde && day.fecha <= hasta) })) };
    const apply = jest.fn(async plan => {
        for (const item of plan.toApply) local.attendance[item.key] = item.record;
        return { appliedCount:plan.toApply.length };
    });
    const db = database();
    const current = jest.fn();
    const store = (opts = {}) => new RevisionesDraftStore({ uid:'user', origin:'origin', target:'target', db, assertCurrent:current, ...opts });
    async function open(uid = 'user', desde = d(1)) {
        modal?.close();
        document.body.innerHTML = '';
        modal = new RevisionesImportModal({ saProjectId:'origin', destination:project, selectedDate:d(7), client:api,
            ensureRange:jest.fn(), readCurrent:async () => local, assertCurrent:current, apply, drafts:store({ uid }) }).open();
        modal.desde = desde;
        await modal._handleFetch();
        expect(modal.error).toBe('');
    }
    return { project, local, response, api, apply, db, current, store, open };
}

test('una asignación en columna es reversible y solo toca a la ficha activa y días marcados', async () => {
    const f = fixture();
    f.local.employees.push({ id:'b', name:'Otro', number:'010', positions:['p','q'] });
    f.response.dias.push({ ...f.response.dias[0], saEmployeeId:'c', origenEmployeeId:'b' });
    await f.open();
    expect(find('[data-person="a"]').getAttribute('aria-pressed')).toBe('true');
    click('[data-mark="' + key(1) + '"]');
    click('[data-batch="q"]');
    expect(modal.plan.toApply.map(i => i.key)).toEqual([key(1)]);
    click('[data-batch="p"]');
    expect(modal.plan.toApply.map(i => i.record.selectedPosition)).toEqual(['q','p','p']);
    expect(modal.plan.conflicts[0].employeeId).toBe('b');
    click('[data-undo-review]');
    expect(modal.plan.toApply).toHaveLength(1);
    tab('history');
    click('[data-redo-review]');
    tab('positions');
    click('[data-clear-employee]');
    click('[data-cancel-batch]');
    expect(modal.plan.toApply).toHaveLength(3);
    click('[data-clear-employee]');
    click('[data-accept-batch]');
    expect(modal.plan.toApply).toHaveLength(0);
    expect(f.apply).not.toHaveBeenCalled();
});

test('protege conflictos reales, decisiones pendientes y cambios manuales en las operaciones masivas', async () => {
    const f = fixture();
    f.local.attendance[key(1)] = { present:true, hoursWorked:5, selectedPosition:'p' };
    await f.open();
    expect(find('[data-cell="' + key(1) + '"]').disabled).toBe(true);
    click('[data-inspect="' + key(2) + '"]');
    click('[data-value="pending"]');
    tab('positions');
    click('[data-batch="p"]');
    expect(modal.plan.toApply.map(i => i.key)).toEqual([key(3)]);
    click('[data-scope="all"]');
    click('[data-batch="q"]');
    expect(find('[data-accept-batch]')).toBeTruthy();
    click('[data-accept-batch]');
    expect(modal.plan.toApply.map(i => i.key)).toEqual([key(2),key(3)]);
    expect(modal.plan.conflicts.map(i => i.key)).toEqual([key(1)]);
});

test('el reparto suma centésimas, conserva extras y permite mover el límite entre dos puestos', async () => {
    const f = fixture();
    await f.open();
    await modal._changeMode(false);
    expect(evenParts(8,3)).toEqual([2.67,2.67,2.66]);
    click('[data-edit="' + key(2) + '"][data-mode="remote"]');
    click('[data-even]');
    const handle = find('[data-dist="hours"] input');
    handle.value = '3';
    handle.dispatchEvent(new Event('input', { bubbles:true }));
    click('[data-save-edit]');
    expect(modal.plan.toApply[0].record.positionHours).toEqual([
        { positionId:'p', hours:3, overtimeHours:0.5 },{ positionId:'q', hours:5, overtimeHours:0.5 }
    ]);
    expect(estimatePay(f.local, modal.work.group, 'admin')).toMatchObject({ proposed:2000, delta:2000, previous:0 });
    expect(estimatePay(f.local, modal.work.group, 'revision')).toBeNull();
    f.project.rol = 'revisor';
    await f.open();
    expect(find('[data-impact]')).toBeNull();
});

test('una confirmación parcial solo entrega al escritor los días confirmados y conserva los demás', async () => {
    const f = fixture();
    await f.open();
    cell(1,'p'); cell(2,'q');
    tab('days');
    confirm(1);
    expect(find('[data-confirm-day="' + d(3) + '"]')).toBeNull();
    click('[data-preview-import]');
    click('[data-included]');
    expect(document.querySelectorAll('[data-queue] article')).toHaveLength(1);
    expect(find('[data-queue]').textContent).toContain('01/09/2026');
    click('[data-return-preview]');
    await modal._handleApply();
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(f.apply.mock.calls[0][0].touchedDates).toEqual([d(1)]);
    expect(Object.keys(f.local.attendance)).toEqual([key(1)]);
    expect(modal.plan.toApply.map(i => i.key)).toEqual([key(2)]);
    expect(modal.plan.conflicts.map(i => i.key)).toEqual([key(3)]);
    expect(modal.work.history).toHaveLength(0);
});

test('confirma todo lo resuelto, permite reabrir y revoca solo la fecha editada', async () => {
    const f = fixture();
    await f.open();
    click('[data-batch="p"]');
    tab('days');
    click('[data-confirm-day=""]');
    expect(modal.confirmed.size).toBe(3);
    confirm(3);
    tab('positions');
    cell(1,'q');
    click('[data-accept-batch]');
    expect([...modal.confirmed]).toEqual([d(2)]);
    click('[data-undo-review]');
    expect([...modal.confirmed]).toEqual([d(1),d(2)]);
});

test('el borrador persiste por usuario y obra, incluso al consultar un intervalo superpuesto', async () => {
    const f = fixture();
    await f.open();
    cell(1,'p'); cell(2,'q');
    tab('days'); confirm(2);
    await modal.drafts.pending;
    const stored = JSON.stringify([...f.db.records.values()]);
    expect(stored).not.toMatch(/María|reservada|Salaries|hourlyRate/);
    expect(await f.store({ target:'other' }).read({ desde:d(1), hasta:d(7) })).toEqual([]);
    await f.open('other');
    expect(modal.choices.size).toBe(0);
    await f.open('user',d(2));
    expect(modal.choices.size).toBe(1);
    expect(modal.confirmed.has(d(2))).toBe(true);
    tab('positions'); cell(3,'p');
    await modal.drafts.pending;
    await f.open();
    expect(modal.choices.size).toBe(3);
    expect(modal.confirmed.has(d(2))).toBe(true);
});

test('si cambia una jornada, solo descarta su decisión y reabre esa fecha', async () => {
    const f = fixture();
    await f.open();
    click('[data-batch="p"]');
    tab('days'); click('[data-confirm-day=""]');
    await modal.drafts.pending;
    f.response.dias[1].horasNormales = 4;
    await f.open();
    expect([...modal.confirmed]).toEqual([d(1),d(3)]);
    expect([...modal.choices.keys()]).toEqual([key(1),key(3)]);
    expect(modal.resumeMessage).toContain('Cambió');
    f.local.localClosures.push({status:'closed', periodStart:d(3), periodEnd:d(3)});
    await f.open();
    expect(modal.confirmed.has(d(3))).toBe(false);
    expect(modal.plan.blockedClosed).toHaveLength(1);
});

test('el guardado en otra pestaña no se pisa y una sesión vencida no puede guardar', async () => {
    const f = fixture();
    const a = f.store(), b = f.store(), range = { desde:d(1), hasta:d(2) };
    await Promise.all([a.read(range),b.read(range)]);
    await a.save(range,[{date:d(1),choices:[]}]);
    await expect(b.save(range,[])).rejects.toThrow('otra pestaña');
    f.current.mockImplementation(() => { throw new Error('Sesión cerrada'); });
    await expect(a.save(range,[])).rejects.toThrow('Sesión cerrada');
});

test('las sugerencias son optativas y un conflicto entre fuentes no se adivina', async () => {
    const f = fixture();
    f.response.dias[0].puestosMini = [{ id:'q', name:'Plomero' }];
    f.response.dias[1].puestosMini = [{ id:'p' },{ id:'q' }];
    await f.open();
    expect(modal.plan.toApply).toHaveLength(0);
    click('[data-hints]');
    expect(modal.plan.toApply.map(i=>i.record.selectedPosition)).toEqual(['q']);
    const prior = Object.fromEntries(['29','30','31'].map(n => ['a-2026-08-'+n, { present:true, selectedPosition:'p', hoursWorked:8 }]));
    const item = modal.plan.review[0];
    expect(suggestPosition({ ...item, day:{} },prior)?.positionId).toBe('p');
    expect(suggestPosition(modal.plan.review[1],prior)).toBeNull();
});

test.each([
    ['las horas de Revisiones', f => { f.response.dias[0].horasNormales = 6; }],
    ['la asistencia de SA', f => { f.local.attendance[key(1)] = { present:true, hoursWorked:3 }; }],
    ['el puesto de la ficha', f => { f.local.positions[0].name = 'Otro puesto'; }],
    ['un cierre local', f => { f.local.localClosures.push({ status:'closed', periodStart:d(1), periodEnd:d(1) }); }],
    ['un cierre remoto', f => { f.response.cierres.push({ status:'closed', period_start:d(1), period_end:d(1) }); }],
    ['la disponibilidad de una jornada', f => { f.response.dias.shift(); }]
])('si cambia %s del día confirmado, jamás se importa el resto del intervalo', async (_, change) => {
    const f = fixture();
    await f.open();
    click('[data-batch="p"]');
    tab('days'); confirm(1);
    click('[data-preview-import]');
    change(f);
    await modal._handleApply();
    expect(f.apply).not.toHaveBeenCalled();
    expect(modal.error).toContain('cambiaron');
    expect(modal.plan).toBeNull();
});

test('una corrección y un cierre de otra fecha permiten guardar el día confirmado', async () => {
    const f = fixture();
    await f.open();
    click('[data-batch="p"]');
    tab('days'); confirm(1);
    f.response.dias[1].horasNormales = 5;
    f.response.huella = 'otra versión';
    f.local.localClosures.push({ status:'closed', periodStart:d(2), periodEnd:d(2) });
    await modal._handleApply();
    expect(Object.keys(f.local.attendance)).toEqual([key(1)]);
    expect(modal.resumeMessage).toContain('Cambiaron otros datos');
    await f.open();
    expect([...modal.choices.keys()]).toEqual([key(3)]);
    expect(modal.plan.blockedClosed.map(i => i.key)).toEqual([key(2)]);
});

test('buscar otro empleado oculta la tabla anterior hasta elegir la ficha correcta', async () => {
    const f = fixture();
    f.local.employees.push({ id:'b', name:'Otra persona', number:'010', positions:['p','q'] });
    f.response.dias.push({ ...f.response.dias[0], origenEmployeeId:'b' });
    await f.open();
    click('[data-mark="' + key(1) + '"]');
    const search = find('[data-search-person]');
    search.value = 'otra';
    search.dispatchEvent(new Event('input', { bubbles:true }));
    expect(find('[data-batch]')).toBeNull();
    click('[data-person="b"]');
    click('[data-batch="p"]');
    expect([...modal.choices.keys()]).toEqual(['b-' + d(1)]);
});

test('no utiliza historial de otra obra, ficha ni fecha para sugerir puestos', async () => {
    const f = fixture();
    await f.open();
    const scope = { enabled:true, projectId:'obra', defaultProjectId:'obra' };
    const prior = Object.fromEntries(['29','30','31'].map(n => ['a-2026-08-'+n, { present:true, selectedPosition:'p' }]));
    const item = modal.plan.review[0];
    expect(suggestPosition(item, prior, scope)?.positionId).toBe('p');
    for (const invalid of [{ projectId:'otra' }, { employeeId:'b' }, { date:d(7) }]) {
        const record = { ...prior['a-2026-08-30'], ...invalid };
        expect(suggestPosition(item, { ...prior, 'a-2026-08-30':record }, scope)).toBeNull();
    }
});

function draftServer(f) {
    let version = 'a'.repeat(64), days = [];
    const change = () => { version = (version === 'a'.repeat(64) ? 'b' : 'a').repeat(64); };
    f.api.reviewDraft = jest.fn(async req => {
        if (req.days) {
            if (req.version !== version) throw new Error('Cambió el borrador');
            change();
            days = copy(req.days);
        }
        return { saProjectId:'target', origenSaId:'origin', desde:d(1), hasta:d(7), version, days:copy(days) };
    });
    return { change, days:() => days };
}

async function sync(action) {
    await cloudProgress(modal,action);
    if (action !== 'read') await cloudProgress(modal,'accept');
}

test('guarda solo decisiones bajo confirmación y recupera o quita la copia sin escribir asistencia', async () => {
    const f = fixture(), cloud = draftServer(f);
    await f.open();
    cell(1,'q');
    tab('days'); confirm(1);
    tab('draft');
    await sync('read');
    await cloudProgress(modal,'upload');
    expect(f.api.reviewDraft).toHaveBeenCalledTimes(1);
    await cloudProgress(modal,'cancel');
    expect(cloud.days()).toEqual([]);
    await sync('upload');
    expect(cloud.days()).toEqual([{ date:d(1), confirmed:expect.stringMatching(/^[a-f0-9]{64}$/),
        choices:[{ action:'remote', positionId:'q', ref:expect.stringMatching(/^[a-f0-9]{64}$/) }] }]);
    await modal.drafts.pending;
    f.db.records.clear(); // Otro equipo con las mismas fichas.
    await f.open();
    expect(modal.choices.size).toBe(0);
    tab('draft');
    await sync('read');
    await sync('download');
    expect(modal.choices.get(key(1))).toEqual({ action:'remote', positionId:'q' });
    expect([...modal.confirmed]).toEqual([d(1)]);
    expect(modal.work.history).toHaveLength(0);
    await sync('remove');
    expect(cloud.days()).toHaveLength(0);
    expect([...modal.confirmed]).toEqual([d(1)]);
    expect(f.apply).not.toHaveBeenCalled();
});

test.each(['upload','download','remove'])('un cambio en la nube bloquea %s sin perder el borrador local', async action => {
    const f = fixture(), cloud = draftServer(f);
    await f.open();
    cell(1,'p');
    tab('draft'); await sync('read'); await sync('upload');
    tab('positions'); cell(1,'q');
    tab('draft'); cloud.change();
    await sync(action);
    expect(modal.cloudError).toBe(true);
    expect(modal.remoteDraft).toBeNull();
    expect(cloud.days()[0].choices[0].positionId).toBe('p');
    expect(modal.choices.get(key(1)).positionId).toBe('q');
});

test('un fallo en el guardado del equipo conserva las decisiones al descargar una copia', async () => {
    const f = fixture();
    draftServer(f);
    await f.open();
    cell(1,'p');
    tab('draft'); await sync('read'); await sync('upload');
    tab('positions'); cell(1,'q');
    tab('draft');
    await modal.drafts.pending;
    f.db.atomicMutate.mockRejectedValueOnce(new Error('Sin espacio'));
    await sync('download');
    expect(modal.cloudError).toBe(true);
    expect(modal.choices.get(key(1)).positionId).toBe('q');
    expect(modal.work.history).toHaveLength(2);
    await f.open();
    expect(modal.choices.get(key(1)).positionId).toBe('q');
});

test('rechaza copias de otra obra y conserva el modo local si el servidor es anterior', async () => {
    const f = fixture();
    await f.open();
    cell(1,'p');
    tab('draft');
    f.api.reviewDraft = jest.fn().mockResolvedValueOnce({ saProjectId:'otro' })
        .mockRejectedValueOnce({ code:'ACCION_DESCONOCIDA' });
    await sync('read');
    expect(modal.cloudMessage).toContain('comprobar');
    await sync('read');
    expect(modal.cloudMessage).toContain('seguir trabajando');
    expect(modal.remoteDraft).toBeNull();
    expect(modal.choices.get(key(1)).positionId).toBe('p');
});

test('reabrir la última fecha no habilita la importación del intervalo sin una acción explícita', async () => {
    const f = fixture();
    await f.open();
    click('[data-batch="p"]');
    tab('days'); confirm(1);
    tab('positions'); cell(1,'q');
    click('[data-accept-batch]');
    expect(modal.confirmed.size).toBe(0);
    expect(find('[data-preview-import]').disabled).toBe(true);
    await modal._handleApply();
    expect(f.apply).not.toHaveBeenCalled();
    tab('days');
    click('[data-all-ready]');
    expect(find('[data-preview-import]').disabled).toBe(false);
    click('[data-preview-import]');
    expect(find('[data-rev-apply]').textContent).toContain('3 jornadas');
});

test('tres puestos admiten reparto, muestran faltantes y permiten copiar un día con los mismos totales', async () => {
    const f = fixture();
    f.local.employees[0].positions.push('r');
    f.local.positions.push({ id:'r', name:'Maestro', hourlyRate:400 });
    await f.open();
    click('[data-edit="' + key(1) + '"][data-mode="remote"]');
    const input = find('[data-regular]');
    input.value = '3';
    input.dispatchEvent(new Event('input',{ bubbles:true }));
    expect(find('[data-balance]').textContent).toContain('Faltan 5 h normales');
    expect(find('[data-save-edit]').disabled).toBe(true);
    click('[data-even]');
    click('[data-save-edit]');
    const parts = modal.choices.get(key(1)).parts;
    expect(parts.map(p => p.hours)).toEqual([2.67,2.67,2.66]);
    click('[data-edit="' + key(2) + '"][data-mode="remote"]');
    expect(find('[data-copy-parts]')).toBeNull();
    click('[data-cancel-edit]');
    click('[data-edit="' + key(3) + '"][data-mode="remote"]');
    click('[data-copy-parts]');
    click('[data-save-edit]');
    expect(modal.choices.get(key(3)).parts).toEqual(parts);
});

test('8 + 3 frente a 11 sin puesto permite asignar todo sin reconstruir las otras filas', async () => {
    const f = fixture();
    f.response.dias[1].horasExtraAutorizadas = 3;
    f.local.attendance[key(2)] = { present:true, hoursWorked:11, overtimeHours:0 };
    await f.open();
    expect(find('[data-cell="' + key(2) + '"]').disabled).toBe(false);
    click('[data-edit="' + key(2) + '"][data-mode="remote"]');
    click('[data-whole="q"]');
    click('[data-save-edit]');
    expect(modal.plan.toApply[0].record).toMatchObject({ selectedPosition:'q', hoursWorked:11, overtimeHours:0 });
    const other = find('[data-job-row="' + key(3) + '"]');
    expect(other).toBeTruthy();
    cell(1,'p');
    expect(find('[data-job-row="' + key(3) + '"]')).toBe(other);
});

test('al convertir extras conserva las horas de cada puesto de SA sin escribir durante la consulta', async () => {
    const f = fixture();
    f.response.dias[1].horasExtraAutorizadas = 3;
    f.local.attendance[key(2)] = { present:true, hoursWorked:8, overtimeHours:3, selectedPosition:'p',
        multiPosition:true, positionHours:[{ positionId:'p', hours:3, overtimeHours:1 },{ positionId:'q', hours:5, overtimeHours:2 }] };
    await f.open();
    expect(modal.plan.toApply[0].record.positionHours).toEqual([
        { positionId:'p', hours:4, overtimeHours:0 },{ positionId:'q', hours:7, overtimeHours:0 }
    ]);
    expect(f.local.attendance[key(2)].overtimeHours).toBe(3);
    expect(f.apply).not.toHaveBeenCalled();
});

test('un cero explícito frente a horas pide decidir y dos ceros no escriben', async () => {
    const f = fixture();
    for (const n of [1,3]) {
        f.response.dias[n-1].horasNormales = 0;
        f.local.attendance[key(n)] = { present:true, hoursWorked:n === 1 ? 8 : 0, overtimeHours:0, selectedPosition:'p' };
    }
    await f.open();
    expect(modal.plan.conflicts.find(i => i.key === key(1)).record.present).toBe(false);
    expect(modal.plan.unchanged.map(i => i.key)).toEqual([key(3)]);
    expect(modal.plan.toApply).toHaveLength(0);
});

test('marcar, asignar, editar y confirmar en grupo conservan la tabla y su desplazamiento', async () => {
    await fixture().open();
    const render = jest.spyOn(modal, '_render');
    const scroll = find('.rv-scroll');
    scroll.scrollTop = 91;
    scroll.scrollLeft = 32;
    click('[data-mark="' + key(1) + '"]');
    click('[data-batch="p"]');
    click('[data-edit="' + key(2) + '"][data-mode="remote"]');
    click('[data-whole="q"]');
    click('[data-save-edit]');
    click('[data-clear-employee]');
    click('[data-accept-batch]');
    expect(find('.rv-scroll')).toBe(scroll);
    expect([scroll.scrollLeft,scroll.scrollTop]).toEqual([32,91]);
    expect(find('.modal-body').hasAttribute('inert')).toBe(false);
    expect(render).not.toHaveBeenCalled();
    expect(modal.work.group.pending).toBe(3);
    expect(modal.work.days.map(day => day.conflicts)).toEqual([1,1,1]);
});

test('una decisión en Jornadas conserva las demás tarjetas y actualiza los contadores', async () => {
    await fixture().open();
    tab('list');
    const other = find('[data-review-key="' + key(3) + '"]');
    expect(other).toBeTruthy();
    click('[data-rev-job="' + key(1) + '"][data-position="p"]');
    expect(find('[data-review-key="' + key(3) + '"]')).toBe(other);
    expect(find('.sc-stats strong').textContent).toBe('1');
    tab('days');
    const day = find('[data-review-date="' + d(3) + '"]');
    confirm(1);
    expect(find('[data-review-date="' + d(3) + '"]')).toBe(day);
    expect(modal.confirmed.has(d(1))).toBe(true);
});

test('calcula sugerencias al mostrar cada ficha y conserva el color al decidir', async () => {
    const f = fixture();
    f.local.positions[0].color = '#119933';
    f.local.employees.push({ id:'b', name:'Otra persona', number:'010', positions:['p','q'] });
    f.response.dias.push({ ...f.response.dias[0], origenEmployeeId:'b', puestosMini:[{id:'p',name:'Ayudante'}] });
    await f.open();
    const other = modal.work.groupMap.get('b').rows[0];
    expect(other.item).not.toHaveProperty('hint');
    click('[data-person="b"]');
    expect(other.suggestion).toMatchObject({ positionId:'p' });
    click('[data-hints]');
    expect(find('[data-cell][aria-pressed="true"]').style.getPropertyValue('--job')).toBe('#119933');
});

test('diagnóstico bajo demanda termina sin datos de la ficha ni cambios en el borrador', async () => {
    const f = fixture();
    await f.open();
    jest.useFakeTimers();
    try {
        click('[data-measure-review]');
        expect(find('[data-measure-review]').disabled).toBe(true);
        jest.advanceTimersByTime(10000);
        expect(find('[data-measure-review]').disabled).toBe(false);
        const report = find('[data-review-report]').textContent;
        expect(report).toContain('pausa máxima');
        expect(report).not.toMatch(/María|Nota reservada/);
        expect(f.db.atomicMutate).not.toHaveBeenCalled();
        click('[data-measure-review]');
        modal.close();
        expect(jest.getTimerCount()).toBeLessThan(5);
    } finally {
        jest.useRealTimers();
    }
});

test('la falta de marca impide confirmar ese día y se conserva al importar los demás', async () => {
    const f = fixture();
    f.local.employees.push({id:'b', active:true, name:'Otro', number:'010', positions:['p']});
    f.local.attendance['b-' + d(1)] = {present:true, hoursWorked:7, overtimeHours:1};
    await f.open();
    cell(1,'p'); cell(2,'q');
    tab('days');
    expect(find('[data-confirm-day="' + d(1) + '"]')).toBeNull();
    confirm(2);
    await modal._handleApply();
    expect(f.apply.mock.calls[0][0].toApply.map(i=>i.key)).toEqual([key(2)]);
    expect(modal.plan.conflicts.filter(i=>i.missingMark).map(i=>i.key)).toEqual(['b-' + d(1)]);
    expect(f.local.attendance['b-' + d(1)].hoursWorked).toBe(7);
});

test('no reutiliza una ausencia del borrador cuando llega la marca de Revisiones', async () => {
    const f = fixture();
    f.local.attendance[key(4)] = {present:true, hoursWorked:8, overtimeHours:0};
    await f.open();
    modal._choose(key(4), {action:'remote'});
    await modal.persist();
    await f.open();
    expect(modal.choices.get(key(4))).toEqual({action:'remote'});
    f.response.dias.push({...f.response.dias[0], fecha:d(4), horasNormales:6});
    await f.open();
    expect(modal.choices.has(key(4))).toBe(false);
    const current = modal.plan.conflicts.find(i => i.key === key(4));
    expect(current.source).toMatchObject({present:true,hoursWorked:6});
    expect(current.missingMark).toBe(false);
});

test('el guardado asíncrono conserva el botón Borrador y su foco', async () => {
    await fixture().open();
    const button = find('[data-rv-view="draft"]');
    button.focus();
    const saving = modal.persist();
    expect(find('[data-rv-view="draft"]')).toBe(button);
    await saving;
    expect(document.activeElement).toBe(button);
    expect(find('[data-save-status]').textContent).toContain('Guardado en este equipo');
    button.click();
    expect(find('[data-cloud="read"]')).toBeTruthy();
});
