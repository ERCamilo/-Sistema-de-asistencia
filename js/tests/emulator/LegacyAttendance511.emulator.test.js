// Solo Firestore local. El adaptador de nube y la lógica de conciliación son los de SA.
const fs = require('node:fs');
const host = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = 'demo-sa-511-notes';
const uid = 'owner-511';
const day = '2026-12-15', key = 'e1-'+day;
const record = {employeeId:'e1',projectId:'p1',date:day,hoursWorked:0,updatedAt:111,
    notes:'Nota de prueba',noteUpdatedAt:123,
    voiceNoteRequests:[{voiceActorUid:uid,voiceRequestId:'4b41c783-3271-44f3-ad9c-7b9370ce468d'}]};
const row = {key:1,status:'pending',kind:'daily',dateKey:day,scope:{enabled:true,projectId:'p1'},records:{[key]:record}};
jest.mock('../../modules/services/MainSyncStore.js',()=>({MainSyncStore:{captureSession:()=>()=>true}}));
jest.mock('../../modules/services/OutboxOwner.js',()=>({ownerStamp:()=>({ownerUid:'owner-511'})}));
jest.mock('../../modules/services/SyncPauseService.js',()=>({isSyncPaused:()=>false}));
jest.mock('../../modules/services/DetachedRestoreGuard.js',()=>({isDetachedRestoreSyncBlocked:()=>false}));
jest.mock('../../modules/services/PersistenceService.js',()=>({
    isDataOperationInProgress:()=>false,isLocalDataWipeInProgress:()=>false,
    isProjectRepairIsolationInProgress:()=>false,isFullImportIsolationInProgress:()=>false
}));
jest.mock('../../modules/config/Config.js',()=>({getDeviceId:()=>'test-511'}));
jest.mock('../../modules/features/projects/EntityProjectScope.js',()=>({
    peekEntityScope:()=>({enabled:true,projectId:'p1'})
}));
jest.mock('../../modules/services/IndexedDBService.js',()=>({}));
(host ? describe : describe.skip)('Recuperación #511 con reglas de SA',()=>{
    let sdk, app, db, api, recoverDay, shim;
    const ref=(type,id,owner=uid)=>sdk.doc(db,'users',owner,type,id);
    beforeAll(async()=>{
        if (!/^127\.0\.0\.1:\d+$/.test(host)) throw Error('Se requiere emulador local');
        const response=await fetch('http://'+host+'/emulator/v1/projects/'+projectId+':securityRules',{
            method:'PUT',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:fs.readFileSync('firestore.rules','utf8')}]}})
        });
        if (!response.ok) throw Error(await response.text());
        sdk=require('firebase/firestore');
        globalThis.__SA_FIRESTORE_SDK__=sdk;
        if (!globalThis.navigator) globalThis.navigator={onLine:true};
        app=require('firebase/app').initializeApp({projectId,apiKey:'demo-511'},'demo-511');
        db=sdk.getFirestore(app);
        sdk.connectFirestoreEmulator(db,'127.0.0.1',Number(host.split(':')[1]),{mockUserToken:{sub:uid,user_id:uid}});
        shim=require('../../modules/data/firebase.js');
        shim.__useDevice({firestore:db,uid});
        recoverDay=require('../../modules/services/LegacyAttendanceRecovery.js').recoverDay;
        await sdk.setDoc(ref('projectsV1','p1'),{id:'p1',status:'active'});
        await sdk.setDoc(ref('employees','e1'),{id:'e1',projectId:'p1'});
    });
    beforeEach(async()=>{
        shim.__hooks.afterTransactionGet=null;
        api=require('../../modules/services/LegacyAttendanceSession.js').legacySession(async()=>true,()=>false);
        Object.assign(api,{list:async()=>[row],local:async()=>({key,...record}),finish:jest.fn(check=>check(row))});
        await sdk.setDoc(ref('attendance',day),{date:day,records:{other:{hoursWorked:10}}});
    });
    afterAll(async()=>{
        if (db) await sdk.terminate(db);
        if (app) await require('firebase/app').deleteApp(app);
    });
    test('agrega solo el registro ausente, conserva terceros y permite repetir',async()=>{
        expect(await recoverDay(api,day)).toBe('recovered');
        const saved=(await sdk.getDocFromServer(ref('attendance',day))).data();
        expect(saved.records).toEqual({other:{hoursWorked:10},[key]:record});
        expect(await recoverDay(api,day)).toBe('matched');
        expect((await sdk.getDocFromServer(ref('attendance',day))).data()).toEqual(saved);
    });
    test('Firestore deniega lecturas de otra cuenta',async()=>{
        await expect(sdk.getDocFromServer(ref('attendance',day,'other-owner'))).rejects.toMatchObject({code:'permission-denied'});
    });
    test('la edición que llega durante la transacción se conserva',async()=>{
        let attempts=0;
        const newer={...record,hoursWorked:9,notes:'Cambio concurrente',updatedAt:456};
        shim.__hooks.afterTransactionGet=async({path,attempt})=>{
            if(path!==ref('attendance',day).path) return;
            attempts++;
            if(attempt===1) await sdk.setDoc(ref('attendance',day),{records:{[key]:newer}},{merge:true});
        };
        expect(await recoverDay(api,day)).toBe('conflict');
        expect(attempts).toBeGreaterThan(1);
        expect(api.finish).not.toHaveBeenCalled();
        expect((await sdk.getDocFromServer(ref('attendance',day))).data().records[key]).toEqual(newer);
    });
    test('repetir el abono conserva un solo pago y respeta una edición concurrente',async()=>{
        const {EmployeeRepository}=require('../../modules/services/EmployeeRepository.js');
        const employee=ref('employees','e2');
        const loan={id:'l1',principal:1000,payments:[]};
        const ledger={id:'e2',projectId:'p1',updatedAt:200,loans:[{...loan,payments:[{id:'pay1',amount:250}]}]};
        await sdk.setDoc(employee,{id:'e2',projectId:'p1',name:'Original',loans:[loan],updatedAt:100});
        let reads=0;
        shim.__hooks.afterTransactionGet=async({path})=>{
            if(path===employee.path && ++reads===1) {
                await sdk.setDoc(employee,{name:'Actualizado',updatedAt:300},{merge:true});
            }
        };
        await EmployeeRepository.saveLoanLedger(ledger,uid);
        expect(reads).toBeGreaterThan(1);
        await EmployeeRepository.saveLoanLedger(ledger,uid);
        const saved=(await sdk.getDocFromServer(employee)).data();
        expect(saved.name).toBe('Actualizado');
        expect(saved.loans[0].payments).toEqual([{id:'pay1',amount:250}]);
        await expect(EmployeeRepository.saveLoanLedger(ledger,'otra')).rejects.toThrow();
    });
    test('una baja en vuelo no elimina el movimiento recreado por otro dispositivo',async()=>{
        const repo=require('../../modules/services/PettyCashRepository.js').PettyCashRepository.movements;
        const item=ref('pettyCash','m1');
        const op={valid:()=>true,ownerUid:uid,operationId:'first'};
        await repo.saveOne({id:'m1',amount:100,updatedAt:100},op);
        let reads=0;
        shim.__hooks.afterTransactionGet=async({path})=>{
            if(path===item.path && ++reads===1) await sdk.setDoc(item,
                {id:'m1',amount:250,updatedAt:200,cashOperationId:'new'});
        };
        const remove=()=>repo.deleteOne('m1',{...op,operationId:'remove',expectedUpdatedAt:100,expectedOperationId:'first'});
        await expect(remove()).rejects.toMatchObject({code:'failed-precondition'});
        expect(reads).toBeGreaterThan(1);
        expect((await sdk.getDocFromServer(item)).data().amount).toBe(250);
        await repo.deleteOne('m1',{...op,expectedUpdatedAt:200,expectedOperationId:'new'});
        await remove();
        expect((await sdk.getDocFromServer(item)).exists()).toBe(false);
    });
});
