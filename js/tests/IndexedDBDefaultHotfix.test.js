import { state } from '../modules/core/AppState.js';
import { loadApplicationData, saveApplicationData } from '../modules/services/PersistenceService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import dataService from '../modules/services/DataService.js';

const initialDefault = state.useIndexedDB;
const snapshot = {useIndexedDB:state.useIndexedDB,isDataLoaded:state.isDataLoaded,settings:state.settings};
beforeEach(()=>{
    jest.clearAllMocks();
    localStorage.clear();
    indexedDBService.loadFullState.mockResolvedValue({employees:[],positions:[],leaders:[],attendance:{},settings:{}});
    indexedDBService.isSupported.mockReturnValue(true);
    indexedDBService.saveState.mockResolvedValue(undefined);
    dataService.loadAll.mockReturnValue(false);
    dataService.saveAll.mockReturnValue(false);
    state.useIndexedDB=undefined;
    state.isDataLoaded=false;
    state.settings={...snapshot.settings};
});
afterEach(()=>{Object.assign(state,snapshot);localStorage.clear();});
test('initial state explicitly prefers IndexedDB',()=>expect(initialDefault).toBe(true));
test('fresh installation with empty IDB does not fall into localStorage on first save',async()=>{
    expect(await loadApplicationData()).toBe(false);
    expect(state.useIndexedDB).toBe(true);
    const result=await saveApplicationData({immediate:true,localOnly:true,skipValidation:true});
    expect(result.localOk).toBe(true);
    expect(indexedDBService.saveState).toHaveBeenCalled();
    expect(dataService.saveAll).not.toHaveBeenCalled();
});
test('failure of localStorage cannot emit data:saved',async()=>{
    state.useIndexedDB=false;
    state.isDataLoaded=true;
    const previous=globalThis.eventBus, emit=jest.fn();
    globalThis.eventBus={emit};
    try{
        expect((await saveApplicationData({immediate:true,localOnly:true,skipValidation:true})).localOk).toBe(false);
        expect(emit).not.toHaveBeenCalledWith('data:saved',expect.anything());
    } finally {globalThis.eventBus=previous;}
});
test('a full localStorage cannot make an already committed legacy migration fail',async()=>{
    localStorage.setItem('asistencia-data','{"employees":[]}');
    dataService.loadAll.mockReturnValue(true);
    const original=Storage.prototype.setItem;
    const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(k,v){
        if(k==='migrated-to-idb') throw new DOMException('full','QuotaExceededError');
        return original.call(this,k,v);
    });
    try {
        expect(await loadApplicationData()).toBe(true);
        expect(state.useIndexedDB).toBe(true);
        expect(indexedDBService.saveState).toHaveBeenCalled();
        expect(localStorage.getItem('asistencia-data')).toBeNull();
    } finally {spy.mockRestore();}
});
test('failed migration retains the old copy and does not claim success',async()=>{
    const old='{"employees":[]}';
    localStorage.setItem('asistencia-data',old);
    dataService.loadAll.mockReturnValue(true);
    indexedDBService.saveState.mockRejectedValueOnce(new DOMException('full','QuotaExceededError'));
    expect(await loadApplicationData()).toBe(false);
    expect(localStorage.getItem('asistencia-data')).toBe(old);
    expect(localStorage.getItem('migrated-to-idb')).toBeNull();
});
