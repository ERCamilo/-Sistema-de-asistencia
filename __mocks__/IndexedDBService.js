/**
 * Mock for IndexedDBService.js
 * All methods are jest.fn() so individual tests can override behavior with
 * mockResolvedValueOnce / mockReturnValueOnce.
 *
 * ⚠️ API parity: el módulo real exporta `indexedDBService` (instancia,
 * named), `IndexedDBService` (clase) y default. PettyCashStore importa la
 * instancia NOMBRADA — si el mock no la exporta, recibe undefined y todos
 * sus try/catch se tragan el fallo en silencio.
 */
const mockService = {
    saveState: jest.fn().mockResolvedValue(undefined),
    loadState: jest.fn().mockResolvedValue(null),
    loadFullState: jest.fn().mockResolvedValue(null),
    clear: jest.fn().mockResolvedValue(undefined),
    clearAll: jest.fn().mockResolvedValue(undefined),
    isSupported: jest.fn().mockReturnValue(true),
    isAvailable: jest.fn().mockReturnValue(true),
    // Comprobantes de caja chica (v9)
    saveReceipt: jest.fn().mockResolvedValue(true),
    getReceipt: jest.fn().mockResolvedValue(null),
    deleteReceipt: jest.fn().mockResolvedValue(true),
    listPendingReceipts: jest.fn().mockResolvedValue([]),
    // Employee photo cache (v16)
    saveEmployeePhoto: jest.fn().mockResolvedValue(null),
    getEmployeePhoto: jest.fn().mockResolvedValue(null),
    replaceEmployeePhoto: jest.fn().mockResolvedValue(null),
    deleteEmployeePhoto: jest.fn().mockResolvedValue(true),
    // Métodos genéricos usados por PettyCashStore (caja chica v10)
    getAll: jest.fn().mockResolvedValue([]),
    // Unit-test fixture only; race/rollback tests bind the actual IDB method.
    withIntegritySnapshot:jest.fn().mockImplementation(async (apply,{isCurrent=()=>true,readProjects=false}={})=>{
        if(!isCurrent())return 0;
        const rows=await mockService.getAll('mainSyncOutbox');
        if(!isCurrent()||(rows||[]).some(row=>row.restoreId&&['pending','dead'].includes(row.status)))return 0;
        const projects=readProjects?await mockService.getAll('projects'):[];
        if(!isCurrent())return 0;
        return apply({projects:projects||[],unconfirmedDateKeys:new Set((rows||[]).filter(row=>row.kind==='daily'&&['pending','dead'].includes(row.status)).map(row=>row.dateKey))});
    }),
    readSnapshotFinancialSurface:jest.fn().mockResolvedValue({payrollClosures:[],pettyCash:{projects:[],periods:[],movements:[]}}),
    get: jest.fn().mockResolvedValue(null),
    query: jest.fn().mockResolvedValue([]),
    getPageByIndex: jest.fn().mockResolvedValue([]),
    atomicMutate: jest.fn().mockImplementation(async (_store, _key, mutator) => mutator(null).value),
    atomicMutateWithBatches: jest.fn().mockImplementation(
        async (_store, _key, mutator) => mutator(null).value
    ),
    update: jest.fn().mockResolvedValue(1),
    delete: jest.fn().mockResolvedValue(undefined),
    replacePendingOutbox: jest.fn().mockImplementation(async (entry,canReplace)=>{
        // Mock models replacement decisions only, not transaction durability.
        const rows=await mockService.getAll('mainSyncOutbox');
        for(const row of rows)if(canReplace(row,entry))await mockService.delete('mainSyncOutbox',row.key);
        return mockService.update('mainSyncOutbox',entry);
    }),
    enqueueEntityOutbox: jest.fn().mockImplementation(async entry=>{
        const rows=await mockService.getAll('mainSyncOutbox');
        const tail=rows.at(-1);
        if(tail&&entry.ownerUid&&tail.ownerUid===entry.ownerUid&&tail.kind==='entities'&&tail.status==='pending'&&!tail.started&&!tail.attempts&&tail.schemaVersion===entry.schemaVersion&&['employees','positions','leaders'].every(field=>JSON.stringify(tail[field])===JSON.stringify(entry[field])))await mockService.delete('mainSyncOutbox',tail.key);
        return mockService.update('mainSyncOutbox',entry);
    }),
    clearOutboxForAuthTransition: jest.fn().mockResolvedValue(true),
    enqueueRestoreBatch: jest.fn(),
    consumeRestoreReceipt: jest.fn().mockResolvedValue(false),
    recordRestoreDecision: jest.fn().mockResolvedValue(false),
    commitEntityOutbox: jest.fn().mockImplementation(async (key,patch,_owner,_status,_lease,expectedRows)=>{
        if(expectedRows){
            for(const row of expectedRows){
                if(patch===null)await mockService.delete("mainSyncOutbox",row.key);
                else if(patch&&patch.attempts!==undefined)await mockService.update("mainSyncOutbox",{...row,...patch});
            }
            return true;
        }
        if(patch===null){await mockService.delete('mainSyncOutbox',key);return true;}
        // Mock only, not a transactional guarantee. Real-IDB suites delegate
        // to the real service, including checkpoint and replacement.
        if(patch.attempts!==undefined){
            const rows=await mockService.getAll('mainSyncOutbox');
            const row=rows.find(r=>r.key===key);
            await mockService.update('mainSyncOutbox',{...row,...patch,key});
        }
        return true;
    }),
    batchUpdate: jest.fn().mockResolvedValue(0),
    reconcilePettyCashSnapshot: jest.fn().mockImplementation(async (store, merge) =>
        merge(await mockService.getAll(store), await mockService.getAll('pettyCashOutbox'))),
    acquireLease: jest.fn().mockResolvedValue(true),
    renewLease: jest.fn().mockResolvedValue(true),
    releaseLease: jest.fn().mockResolvedValue(true),
    batchDelete: jest.fn().mockResolvedValue(0),
    getAttendanceRecoveryProtectedKeys: jest.fn().mockResolvedValue(new Set()),
    getAttendanceByDateRange: jest.fn().mockResolvedValue([]),
    // R07 A2b: init (no-op in mock — tests use real IDB) and atomicUpdate
    init: jest.fn().mockResolvedValue(undefined),
    atomicUpdate: jest.fn().mockResolvedValue(true)
};

export const IndexedDBService = mockService;
export const indexedDBService = mockService;
export default mockService;
