import 'fake-indexeddb/auto';
import fs from 'fs';
import path from 'path';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { bindAuthOwner, pauseOwner, resumeForOwner, markExplicitLogout } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { announceDatasetReplaced, DATASET_REPLACED_LS_KEY, installCrossTabDatasetGuard, readDatasetReplacement, isFencedReplacement } from '../modules/services/CrossTabDatasetGuard.js';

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

const reloadBody = source.slice(source.indexOf('let _detachedDecisionPending = false;'), source.indexOf('async function prepareOutboxSession'));
function reloadHarness() {
    let blocked = false, reloads = 0;
    let listener;
    let timerId = 0;
    const pending = new Map();
    const notices = [];
    const win = {addEventListener: (name, fn) => { if (name === 'storage') listener = fn; }};
    const context = {
        window: win, installCrossTabDatasetGuard: options => installCrossTabDatasetGuard({...options, win}),
        DETACHED_RESTORE_LS_KEY: 'detached-test',
        beginLocalDataWipe: () => { blocked = true; },
        showNotification: msg => notices.push(msg),
        setTimeout: fn => { const id=++timerId; pending.set(id,fn); return id; },
        clearTimeout: id => pending.delete(id),
        location: {reload: () => { reloads++; }},
        readDatasetReplacement,
        isFencedReplacement
    };
    const reloadStaleTab = new Function(...Object.keys(context), reloadBody + '\nreturn reloadStaleTab;')(...Object.values(context));
    const marker = reason => JSON.stringify({tab:'other-tab', nonce:String(++timerId), at:Date.now(), reason});
    const publish = (reason, {notify=true}={}) => {
        const oldValue = localStorage.getItem(DATASET_REPLACED_LS_KEY);
        const newValue = reason === null ? null : marker(reason);
        if (newValue === null) localStorage.removeItem(DATASET_REPLACED_LS_KEY);
        else localStorage.setItem(DATASET_REPLACED_LS_KEY, newValue);
        const notifyStorage = () => listener({key: DATASET_REPLACED_LS_KEY, oldValue, newValue});
        if (notify) notifyStorage();
        return notifyStorage;
    };
    const runTimers = () => { for (const [id, fn] of [...pending]) { if (pending.delete(id)) fn(); } };
    return { reloadStaleTab, publish, runTimers, isBlocked:()=>blocked, reloadCount:()=>reloads, pendingCount:()=>pending.size, notices };
}

test.each(['replace-in-progress', 'replace-failed'])('FILE abort with %s marker visible before storage event defers reload until ready', async reason => {
    const reload = reloadHarness();
    const state = {settings:{}, employees:[previousEmployee], positions:[], leaders:[], attendance:{}, tempAssignments:[], dayHoursConfig:{}};
    let isolated = false, event;
    const epoch = {value:0};
    const put = IDBObjectStore.prototype.put;
    jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (record,...args) {
        const req = put.call(this,record,...args);
        if (this.name === 'pettyCashMovements' && record.id === 'fresh') req.addEventListener('success', () => {
            event = reload.publish(reason,{notify:false});
        },{once:true});
        return req;
    });
    const ctx = {
        state, payrollClosureRestoreOptions:()=>({}),assertFilePettyCashShape:()=>{},
        preparePettyCashBackupForRestore:pettyCash=>({pettyCash}),stampDatasetEpochOptions:()=>({__datasetEpoch:0,__datasetEpochRef:epoch}),
        PettyCashStore, readRestoreProjectPointers:()=>({}),prepareRestoreProjectSurface:async()=>null,
        beginFullImportIsolation:()=>{isolated=true;},endFullImportIsolation:()=>{isolated=false;},
        isLocalDataWipeInProgress:reload.isBlocked,reloadStaleTab:message=>{expect(isolated).toBe(true);reload.reloadStaleTab(message);},
        stateManager:{batchSetState:f=>f(),getState:()=>state},sanitizeExportConfig:()=>{},sanitizePositions:()=>{},
        invalidateAllStats:()=>{},buildAttendanceIndex:()=>{},render:()=>{},
        saveToIndexedDB:async options=>{if(reload.isBlocked()) return false; try {await db.saveState(state,{...options,entityScope:{enabled:false}});return true;} catch(_){return false;}},
        resumeSuspendedSaveOptions:()=>{throw Error('stale save resumed');},handleRestoreProjectChoiceRequired:()=>false,
        logError:()=>{},showNotification:()=>{},translateError:e=>e.message
    };
    const execute = new Function(...Object.keys(ctx),body+'\nreturn applyBackupData;')(...Object.values(ctx));
    expect(await execute(payload)).toBe(false);
    expect(await db.getAll('employees')).toEqual([previousEmployee]);
    expect(isolated).toBe(false);
    expect(reload.isBlocked()).toBe(true);
    expect(event).toBeDefined();
    // Simulate delayed delivery of storage event after the FILE catch.
    event(); reload.runTimers();
    expect(reload.reloadCount()).toBe(0);
    expect(await ctx.saveToIndexedDB({})).toBe(false);
    expect(await db.getAll('employees')).toEqual([previousEmployee]);
    reload.publish('replace-failed'); reload.runTimers();
    expect(reload.reloadCount()).toBe(0);
    reload.publish('cloud-replace'); reload.publish('cloud-replace'); reload.runTimers();
    expect(reload.reloadCount()).toBe(1);
    expect(reload.isBlocked()).toBe(true);
});

test.each(['replace-in-progress','replace-failed'])('fence %s visible after scheduling but before timer prevents reload even before storage notification', reason => {
    const reload = reloadHarness();
    reload.reloadStaleTab('stale');
    expect(reload.pendingCount()).toBe(1);
    const event = reload.publish(reason,{notify:false});
    reload.runTimers();
    expect(reload.reloadCount()).toBe(0);
    event();
    reload.publish('cloud-replace');reload.runTimers();
    expect(reload.reloadCount()).toBe(1);
});

test('invalidated marker from a completed replacement still blocks and reloads once', () => {
    const reload = reloadHarness();
    reload.publish(null);
    expect(reload.isBlocked()).toBe(true);
    reload.runTimers();
    expect(reload.reloadCount()).toBe(1);
});

test('onReplacing cancels an already scheduled reload before the timer executes', () => {
    const reload = reloadHarness();
    reload.reloadStaleTab('stale');
    expect(reload.pendingCount()).toBe(1);
    reload.publish('replace-in-progress');
    expect(reload.pendingCount()).toBe(0);
    expect(reload.isBlocked()).toBe(true);
    reload.publish('cloud-replace'); reload.runTimers();
    expect(reload.reloadCount()).toBe(1);
    reload.publish('cloud-replace'); reload.runTimers();
    expect(reload.reloadCount()).toBe(1);
});

test('a late pending event cannot cancel a ready completion reload', () => {
    const reload = reloadHarness();
    const pendingEvent = reload.publish('replace-in-progress',{notify:false});
    reload.publish('cloud-replace');
    pendingEvent();
    expect(reload.pendingCount()).toBe(1);
    reload.runTimers();
    expect(reload.reloadCount()).toBe(1);
});
