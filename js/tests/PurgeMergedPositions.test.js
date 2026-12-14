import 'fake-indexeddb/auto';
import { IndexedDBService as RealIndexedDBService } from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { sanitizePositions, purgeMergedPositionsFromLocalStore, getPendingCloudPositionDeletes, clearPendingCloudPositionDeletes } from '../modules/services/PersistenceService.js';
import { stateManager } from '../modules/core/AppState.js';

/**
 * Los puestos fusionados por nombre también se borran de IndexedDB (después de
 * guardar el remapeo). Sin esto volvían en cada arranque y se fusionaban otra vez.
 */
describe('purga local de puestos fusionados', () => {
    let snapshot, db, originalPurge, serial=0;
    beforeEach(async () => {
        if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
        db=new RealIndexedDBService('purge-wiring-'+(++serial));await db.init();
        originalPurge=indexedDBService.purgeMergedPositions;
        indexedDBService.purgeMergedPositions=jest.fn((...args)=>db.purgeMergedPositions(...args));
        snapshot = { positions: stateManager._state.positions, employees: stateManager._state.employees, attendance: stateManager._state.attendance };
        indexedDBService.delete.mockClear();
        clearPendingCloudPositionDeletes();
    });
    afterEach(() => {stateManager.setState(snapshot, { silent: true });db.db.close();
        if(originalPurge===undefined)delete indexedDBService.purgeMergedPositions;else indexedDBService.purgeMergedPositions=originalPurge;});

    test('borra el duplicado fusionado y conserva el master', async () => {
        stateManager.setState({
            positions: [{ id: 'uuid-albanil', name: 'Albañil' }, { id: 'albanil', name: 'Albañil' }],
            employees: [{ id: 'e1', positions: ['albanil'], positionSalaries: { albanil: 250 } }],
            attendance: {}
        }, { silent: true });
        for(const pos of stateManager._state.positions)await db.update('positions',pos);
        expect(sanitizePositions(stateManager._state)).toBe(true);
        for(const emp of stateManager._state.employees)await db.update('employees',emp);

        expect(getPendingCloudPositionDeletes()).not.toContain('albanil');
        expect(await purgeMergedPositionsFromLocalStore()).toBe(1);
        expect(getPendingCloudPositionDeletes()).not.toContain('albanil');
        expect(await db.get('positions','albanil')).toBeUndefined();
        expect(await db.get('positions','uuid-albanil')).toMatchObject({id:'uuid-albanil'});
        expect(indexedDBService.delete).not.toHaveBeenCalled();
        // Ya purgado: no se repite.
        expect(await purgeMergedPositionsFromLocalStore()).toBe(0);
    });

    test('no borra un puesto que algo en memoria sigue usando', async () => {
        stateManager.setState({
            positions: [{ id: 'uuid-cubo', name: 'Cubo' }, { id: 'cubo', name: 'Cubo' }],
            employees: [],
            attendance: {}
        }, { silent: true });
        for(const pos of stateManager._state.positions)await db.update('positions',pos);
        sanitizePositions(stateManager._state);
        // Un merge remoto posterior reintroduce la referencia vieja.
        stateManager._state.employees.push({ id: 'e2', positions: ['cubo'] });
        expect(await purgeMergedPositionsFromLocalStore()).toBe(0);
        expect(getPendingCloudPositionDeletes()).not.toContain('cubo');
        expect(indexedDBService.delete).not.toHaveBeenCalled();
        expect(await db.get('positions','cubo')).toMatchObject({id:'cubo'});
    });
});
