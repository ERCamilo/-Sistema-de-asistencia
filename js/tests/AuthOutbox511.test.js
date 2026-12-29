import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import db from '../modules/services/IndexedDBService.js';

const day = '2026-12-15';
const scope = projectId => ({enabled:true, projectId, defaultProjectId:'A'});
const daily = (key, projectId, dateKey=day) => ({
    kind:'daily', status:'pending', key, dateKey, scope:scope(projectId), records:{}
});

beforeEach(() => {
    db.delete.mockReset().mockResolvedValue(undefined);
    db.update.mockReset().mockResolvedValue(undefined);
    db.getAll.mockReset().mockResolvedValue([]);
});

test('una edición de B solo sustituye la foto anterior de B para esa fecha', async () => {
    db.getAll.mockResolvedValue([daily(1,'A'), daily(2,'B'), {...daily(3,'B'),scope:null}]);
    await MainSyncStore.enqueueDaily(day, {}, scope('B'));
    expect(db.delete.mock.calls).toEqual([['mainSyncOutbox',2]]);
});

test('si falla la escritura nueva se conserva la última asistencia pendiente', async () => {
    db.getAll.mockResolvedValue([daily(1,'A')]);
    db.update.mockRejectedValueOnce(new Error('quota'));
    await expect(MainSyncStore.enqueueDaily(day, {}, scope('A'))).rejects.toThrow('quota');
    expect(db.delete).not.toHaveBeenCalled();
});

test.each(['logout','pause','generation'])('lote fallido sin reintento individual tras %s', async reason => {
    db.getAll.mockResolvedValue([daily(1,'A'), daily(2,'A','2026-12-16')]);
    let stopped = false;
    const guards = {
        hasSession: () => !(stopped && reason==='logout'),
        isPaused: () => stopped && reason==='pause',
        isApplyingRemote: () => false,
        saveDailyBatch: jest.fn(async () => {
            stopped = true;
            if (reason==='generation') MainSyncStore.bumpGeneration();
            throw new Error('interrupted');
        }),
        saveDaily: jest.fn(),
        onCloudResult: jest.fn()
    };
    await MainSyncStore.flush(guards);
    expect(guards.saveDailyBatch).toHaveBeenCalledTimes(1);
    expect(guards.saveDaily).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
});

test.each(['abort','complete'])('put exitoso debe esperar el resultado final de la transacción (%s)', async outcome => {
    const real = jest.requireActual('actual/services/IndexedDBService.js').default;
    const request = {result:17};
    const tx = {objectStore:()=>({put:()=>request})};
    const service = Object.create(real);
    service.init = async () => {};
    service.db = {transaction:()=>tx};
    let settled = false;
    const write = service.update('mainSyncOutbox', {kind:'daily'}).then(key=>{
        settled=true;
        return key;
    });
    await Promise.resolve();
    request.onsuccess?.();
    await Promise.resolve();
    expect(settled).toBe(false);
    if (outcome==='abort') {
        tx.error = new Error('quota');
        tx.onabort();
        await expect(write).rejects.toThrow('quota');
    } else {
        tx.oncomplete();
        await expect(write).resolves.toBe(17);
    }
});
