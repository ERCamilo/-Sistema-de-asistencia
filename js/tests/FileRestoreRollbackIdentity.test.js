import 'fake-indexeddb/auto';
import fs from 'fs';
import path from 'path';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { bindAuthOwner, pauseOwner, resumeForOwner, markExplicitLogout } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { announceDatasetReplaced } from '../modules/services/CrossTabDatasetGuard.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const source = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const body = source.slice(source.indexOf('async function applyBackupData('), source.indexOf('// Reanudar después de elegir obra'));
const previousEmployee = { id: 'old', number: '1' };
const importedEmployee = { id: 'new', number: '2' };
const payload = {data: { employees: [importedEmployee], pettyCash: {projects:[], periods:[], movements:[{id:'fresh'}]}}};
let db, uid;

beforeEach(async () => {
    localStorage.clear();
    uid = 'A'; claimLocalOwnership(uid); bindAuthOwner(() => uid); resumeForOwner(uid);
    db = new IndexedDBService('rollback-file-' + Math.random()); await db.init();
    await db.update('employees', previousEmployee);
});
afterEach(() => { jest.restoreAllMocks(); db.db.close(); clearLocalOwnership(); });

test.each(['logout', 'explicit-logout', 'owner-switch', 'owner-aba', 'other-tab', 'epoch'])('FILE failure after %s cannot expose provisional state to a later save', async change => {
    const state = {settings:{}, employees:[previousEmployee], positions:[], leaders:[], attendance:{}, tempAssignments:[], dayHoursConfig:{}};
    const epoch = {value: 0};
    let isolated = false, blocked = false, reloaded = false, resumed = false, changed = false;
    const saveToIndexedDB = async options => {
        if (blocked) return false;
        try { await db.saveState(state, { ...options, entityScope: {enabled:false} }); return true; }
        catch (_) { return false; }
    };
    const put = IDBObjectStore.prototype.put;
    jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (record, ...args) {
        const request = put.call(this, record, ...args);
        if (this.name === 'pettyCashMovements' && record.id === 'fresh') request.addEventListener('success', () => {
            changed = true;
            if (change === 'logout') { uid = null; pauseOwner(); }
            if (change === 'explicit-logout') { markExplicitLogout(true); uid = null; pauseOwner(); }
            if (change === 'owner-aba') { claimLocalOwnership('B'); claimLocalOwnership('A'); }
            if (change === 'owner-switch') { uid = 'B'; pauseOwner(); claimLocalOwnership(uid); resumeForOwner(uid); }
            if (change === 'other-tab') announceDatasetReplaced('other-tab');
            if (change === 'epoch') { epoch.value++; /* force transaction abort using identity predicate below */ }
        }, {once:true});
        return request;
    });
    const ctx = {
        state, payrollClosureRestoreOptions:()=>({}), assertFilePettyCashShape:()=>{},
        preparePettyCashBackupForRestore:pettyCash=>({pettyCash}), stampDatasetEpochOptions:()=>({__datasetEpoch:epoch.value,__datasetEpochRef:epoch}),
        PettyCashStore, readRestoreProjectPointers:()=>({}), prepareRestoreProjectSurface:async()=>null,
        beginFullImportIsolation:()=>{isolated=true;return {pending:true};},
        endFullImportIsolation:()=>{ isolated=false; },
        isLocalDataWipeInProgress:()=>blocked, reloadStaleTab:()=>{ expect(isolated).toBe(true); blocked=true; reloaded=true; },
        stateManager:{batchSetState:f=>f(),getState:()=>state}, sanitizeExportConfig:()=>{},sanitizePositions:()=>{},
        invalidateAllStats:()=>{},buildAttendanceIndex:()=>{},render:()=>{},
        saveToIndexedDB, resumeSuspendedSaveOptions:()=>{ resumed=true; },
        handleRestoreProjectChoiceRequired:()=>false, logError:()=>{}, showNotification:()=>{},translateError:e=>e.message
    };
    const execute = new Function(...Object.keys(ctx), body + '\nreturn applyBackupData;')(...Object.values(ctx));
    expect(await execute(payload)).toBe(false);
    expect(changed).toBe(true);
    expect(await db.getAll('employees')).toEqual([previousEmployee]);
    expect(isolated).toBe(false);
    if (change === 'logout') {
        expect(state.employees).toEqual([previousEmployee]);
        expect(resumed).toBe(true);
        expect(await saveToIndexedDB({})).toBe(true);
    } else {
        expect(reloaded).toBe(true);
        expect(resumed).toBe(false);
        expect(await saveToIndexedDB({})).toBe(false);
    }
    expect(await db.getAll('employees')).toEqual([previousEmployee]);
});
