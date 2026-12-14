// Real SDK and rules, isolated loopback project only. Never uses production.
const fs=require('fs'),path=require('path');
const HOST=process.env.FIRESTORE_EMULATOR_HOST||'';
const PROJECT='demo-sa-partial-entity-397';
const OWNER='fixture-owner',OTHER='fixture-other';
const suite=HOST?describe:describe.skip;
let sdk,apps;
if(HOST){
    if(!/^(127\.0\.0\.1|localhost):\d+$/.test(HOST))throw Error('Loopback emulator required');
    sdk=require('firebase/firestore');apps=require('firebase/app');
    globalThis.__SA_FIRESTORE_SDK__=sdk;sdk.setLogLevel('silent');
}
// Browser-only UI modules attach their singleton here; no DOM is rendered.
// Node EventTarget provides real listener semantics for the account domain imports.
if(!globalThis.window)globalThis.window=Object.assign(new EventTarget(),{location:{host:HOST}});
if(!globalThis.crypto?.subtle)globalThis.crypto=require('node:crypto').webcrypto;
if(!globalThis.localStorage){
    const values=new Map();
    globalThis.localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),clear:()=>values.clear()};
}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
let serial=0;
suite('F02.4d: real Firestore transaction fence and account rules',()=>{
    let clients;
    async function request(method,route,body){
        const res=await fetch('http://'+HOST+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
        if(!res.ok)throw Error('Emulator HTTP '+res.status+' '+await res.text());
    }
    function client(uid=OWNER){
        const app=apps.initializeApp({projectId:PROJECT,apiKey:'synthetic-key'},'entity-audit-'+ ++serial);
        const firestore=sdk.getFirestore(app);
        const [host,port]=HOST.split(':');
        sdk.connectFirestoreEmulator(firestore,host,Number(port),{mockUserToken:{sub:uid,user_id:uid}});
        let m;
        jest.isolateModules(()=>{
            m={fb:require('../../modules/data/firebase.js'),
                employees:require('../../modules/services/EmployeeRepository.js').EmployeeRepository,
                positions:require('../../modules/services/PositionRepository.js').PositionRepository,
                leaders:require('../../modules/services/LeaderRepository.js').LeaderRepository,
                service:require('../../modules/services/FirebaseService.js').default,
                payroll:require('../../modules/features/payroll/PayrollClosureRepository.js').PayrollClosureRepository,
                payrollEvidence:require('../../modules/features/payroll/PayrollClosureMerge.js').payrollPaymentEvidence,
                loanAccount:require('../../modules/features/loans/LoanAccount.js'),
                cash:require('../../modules/services/PettyCashRepository.js').PettyCashRepository,
                voidClosure:require('../../modules/features/payroll/PayrollClosure.js').voidPayrollClosure,
                closureSnapshot:require('../../modules/features/payroll/PayrollClosure.js').buildPayrollClosureSnapshot,
                buildClosure:require('../../modules/features/payroll/PayrollClosure.js').buildPayrollClosure,
                flags:require('../../modules/config/FeatureFlags.js'),notification:require('../../modules/components/Notification.js').Notification};
        });
        m.fb.__useDevice({firestore,uid});
        m.flags.setProjectsEnabled(false);
        // The remote writers are real; toast rendering is outside this Node fixture.
        m.notification.success=()=>{};m.notification.info=()=>{};
        const c={app,firestore,...m};clients.push(c);return c;
    }
    const ref=(c,kind,uid=OWNER)=>sdk.doc(c.firestore,'users',uid,kind,'e1');
    const value=(name,updatedAt=1000)=>({id:'e1',name,updatedAt});
    beforeAll(async()=>request('PUT','/emulator/v1/projects/'+PROJECT+':securityRules',{rules:{files:[{name:'firestore.rules',content:fs.readFileSync(path.resolve(__dirname,'../../../firestore.rules'),'utf8')}]}}));
    // Each test models an independent synthetic dataset/device, not a user deleting
    // their entire remote collection. Keep provenance across clients/reopens WITHIN a case.
    beforeEach(async()=>{clients=[];localStorage.clear();await request('DELETE','/emulator/v1/projects/'+PROJECT+'/databases/(default)/documents');});
    afterEach(async()=>{for(const c of clients){await sdk.terminate(c.firestore);await apps.deleteApp(c.app);}});
    test.each(['employees','positions','leaders'])('%s: losing fence after transaction read prevents write',async kind=>{
        const a=client(),b=client();
        await sdk.setDoc(ref(b,kind),value('original'));
        const reached=deferred(),release=deferred();
        let current=true;
        a.fb.__hooks.afterTransactionGet=async()=>{reached.resolve();await release.promise;};
        const pending=a[kind].saveMany([value('edited',2000)],{mergeRemote:true,ensureCurrent:async()=>current,suppressSyncStatus:true});
        try{await Promise.race([reached.promise,pending]);current=false;}
        finally{release.resolve();}
        expect(await pending).toMatchObject({written:0,saved:[],failed:[{id:'e1',code:'aborted'}]});
        expect((await sdk.getDocFromServer(ref(b,kind))).data().name).toBe('original');
    });
    test.each(['positions','leaders'])('%s: stale edit cannot overwrite a newer remote document',async kind=>{
        const a=client(),b=client();
        await sdk.setDoc(ref(b,kind),value('newer',2000));
        const result=await a[kind].saveMany([value('older')],{mergeRemote:true});
        expect(result).toMatchObject({written:0,failed:[{id:'e1',code:'failed-precondition',reviewReason:'remote-newer'}]});
        expect((await sdk.getDocFromServer(ref(b,kind))).data().name).toBe('newer');
        expect(await a[kind].saveMany([value('valid',3000)],{mergeRemote:true})).toMatchObject({written:1,failed:[]});
        expect((await sdk.getDocFromServer(ref(b,kind))).data().name).toBe('valid');
    });
    test('account changes after read: original and new account remain unchanged',async()=>{
        const a=client(),b=client(),other=client(OTHER);
        await sdk.setDoc(ref(b,'employees'),value('original'));
        await sdk.setDoc(ref(other,'employees',OTHER),value('other'));
        const reached=deferred(),release=deferred();
        a.fb.__hooks.afterTransactionGet=async()=>{reached.resolve();await release.promise;};
        const pending=a.employees.saveMany([value('edited',2000)],{mergeRemote:true});
        try{await Promise.race([reached.promise,pending]);a.fb.__useDevice({firestore:other.firestore,uid:OTHER});}
        finally{release.resolve();}
        expect(await pending).toMatchObject({written:0,failed:[{id:'e1',code:'unauthenticated'}]});
        expect((await sdk.getDocFromServer(ref(b,'employees'))).data().name).toBe('original');
        expect((await sdk.getDocFromServer(ref(other,'employees',OTHER))).data().name).toBe('other');
    });
    test('transaction retry rechecks fence before committing an obsolete attempt',async()=>{
        const a=client(),b=client();
        await sdk.setDoc(ref(b,'positions'),value('original'));
        const reached=deferred(),release=deferred();
        let current=true,attempts=0;
        a.fb.__hooks.afterTransactionGet=async({attempt})=>{
            attempts=attempt;
            if(attempt===1){reached.resolve();await release.promise;}
            else current=false;
        };
        const pending=a.positions.saveMany([value('local',3000)],{mergeRemote:true,ensureCurrent:async()=>current,suppressSyncStatus:true});
        try{
            await Promise.race([reached.promise,pending]);
            await sdk.setDoc(ref(b,'positions'),value('peer',2000));
        }finally{release.resolve();}
        expect(await pending).toMatchObject({written:0,failed:[{id:'e1',code:'aborted'}]});
        expect(attempts).toBeGreaterThan(1);
        expect((await sdk.getDocFromServer(ref(b,'positions'))).data().name).toBe('peer');
    });
    test.each(['settings','daily'])('%s: losing verified fence during real read leaves server document untouched',async kind=>{
        const a=client(),b=client();
        const target=kind==='settings'?sdk.doc(b.firestore,'users',OWNER,'data','settings'):sdk.doc(b.firestore,'users',OWNER,'attendance','2026-12-01');
        const original=kind==='settings'?{settings:{localUpdatedAt:1000,theme:'old'}}:{date:'2026-12-01',records:{e1:{employeeId:'e1',hoursWorked:8,updatedAt:1000}}};
        await sdk.setDoc(target,original);
        let current=true;
        a.fb.__hooks.afterGetDoc=async()=>{current=false;};
        const attempt=kind==='settings'?a.service.saveSettings({localUpdatedAt:2000,theme:'new'},{ensureCurrent:async()=>current}):
            a.service.saveDailyAttendance('2026-12-01',{e1:{employeeId:'e1',hoursWorked:9,updatedAt:2000}},{ensureCurrent:async()=>current});
        await expect(attempt).rejects.toMatchObject({code:'aborted'});
        expect((await sdk.getDocFromServer(target)).data()).toEqual(original);
    });
    test('daily batch SDK retry rejects lost fence and retains concurrent peer attendance',async()=>{
        const a=client(),b=client();
        const target=sdk.doc(b.firestore,'users',OWNER,'attendance','2026-12-01');
        await sdk.setDoc(target,{date:'2026-12-01',records:{e1:{employeeId:'e1',hoursWorked:8,updatedAt:1000}}});
        const reached=deferred(),release=deferred();
        let current=true,attempts=0;
        a.fb.__hooks.afterTransactionGet=async({attempt})=>{
            attempts=attempt;
            if(attempt===1){reached.resolve();await release.promise;}else current=false;
        };
        const pending=a.service.saveDailyAttendanceBatch([{dateKey:'2026-12-01',records:{e1:{employeeId:'e1',hoursWorked:10,updatedAt:3000}}}],{ensureCurrent:async()=>current});
        try{
            await Promise.race([reached.promise,pending]);
            await sdk.setDoc(target,{date:'2026-12-01',records:{e1:{employeeId:'e1',hoursWorked:9,updatedAt:2000}}});
        }finally{release.resolve();}
        await expect(pending).rejects.toMatchObject({code:'aborted'});
        expect(attempts).toBeGreaterThan(1);
        expect((await sdk.getDocFromServer(target)).data().records.e1.hoursWorked).toBe(9);
    });
    test('payroll real transaction rejects ABA session change after read',async()=>{
        const a=client(),b=client(),other=client(OTHER);
        const closure=a.buildClosure({periodStart:'2026-08-01',periodEnd:'2026-08-15',rows:[{id:1,_employeeId:'e1',_employeeName:'Synthetic',_number:'1',_brutoOriginal:1000,_bonuses:0,_deductions:0,_loans:0,monto:1000}],fingerprint:'fence-payroll',closedAt:100,closedBy:'fixture'});
        const target=sdk.doc(b.firestore,'users',OWNER,'payrollClosures',closure.id);
        a.fb.__hooks.afterTransactionGet=async()=>{a.fb.__useDevice({firestore:other.firestore,uid:OTHER});a.fb.__useDevice({firestore:a.firestore,uid:OWNER});};
        await expect(a.payroll.saveOne(closure)).rejects.toMatchObject({code:'unauthenticated'});
        expect((await sdk.getDocFromServer(target)).exists()).toBe(false);
        a.fb.__hooks.afterTransactionGet=null;
        expect(await a.payroll.saveOne(closure)).toMatchObject({written:true});
        expect((await sdk.getDocFromServer(target)).exists()).toBe(true);
    });
    test('payroll exact evidence in closure transaction rejects concurrent changed amount, preserves unrelated loans',async()=>{
        const a=client(),b=client();
        const employee={id:'e1',updatedAt:100,loans:[{id:'l1',amount:1000,payments:[{id:'p1',amount:250,date:'2026-08-15',voided:false,source:'payroll',payrollChargeKeys:['charge1']}]}]};
        const closure=a.buildClosure({periodStart:'2026-08-01',periodEnd:'2026-08-15',rows:[{_employeeId:'e1',_employeeName:'Synthetic',_number:'1',_brutoOriginal:1000,_loans:250,monto:750}],
            paymentRefs:[{employeeId:'e1',loanId:'l1',paymentId:'p1'}],fingerprint:'exact-payroll-evidence',closedAt:100});
        const evidence=a.payrollEvidence(closure,[employee]);
        const empRef=sdk.doc(b.firestore,'users',OWNER,'employees','e1');
        const target=sdk.doc(b.firestore,'users',OWNER,'payrollClosures',closure.id);
        const changed=JSON.parse(JSON.stringify(employee));changed.loans[0].payments[0].amount=300;
        await sdk.setDoc(empRef,changed);
        await expect(a.payroll.saveOne(closure,{paymentEvidence:evidence})).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(target)).exists()).toBe(false);
        await sdk.setDoc(empRef,{...employee,loans:[...employee.loans,{id:'other',amount:500,payments:[]}]});
        expect(await a.payroll.saveOne(closure,{paymentEvidence:evidence})).toMatchObject({written:true});
        expect((await sdk.getDocFromServer(empRef)).data().loans).toHaveLength(2);
    });
    test('restored linked closure requires captured evidence and matches remote payment inside transaction',async()=>{
        const a=client(),b=client();
        const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,
            rows:[{_employeeId:'e1',_number:'1',_employeeName:'Fixture',_brutoOriginal:1000,_loans:250,monto:750}]};
        const closure=a.buildClosure({...opts,fingerprint:JSON.stringify(a.closureSnapshot(opts))});
        closure.linkedPaymentRefs=[{employeeId:'e1',loanId:'l1',paymentId:'p1',amount:250}];
        closure.registrationKind='registered-payroll';
        const employee={id:'e1',loans:[{id:'l1',payments:[{id:'p1',amount:250,date:'2026-08-15',payrollClosureId:closure.id,payrollClosureLinked:true}]}]};
        const target=sdk.doc(b.firestore,'users',OWNER,'payrollClosures',closure.id);
        await expect(a.payroll.saveRestoreExact(closure,()=>true)).rejects.toMatchObject({code:'failed-precondition'});
        const changed=JSON.parse(JSON.stringify(employee));changed.loans[0].payments[0].payrollClosureId='other-closure';
        await sdk.setDoc(ref(b,'employees'),changed);
        await expect(a.payroll.saveRestoreExact(closure,()=>true,[employee])).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(target)).exists()).toBe(false);
        await sdk.setDoc(ref(b,'employees'),employee);
        expect(await a.payroll.saveRestoreExact(closure,()=>true,[employee])).toMatchObject({written:true});
        expect(await a.payroll.saveRestoreExact(closure,()=>true,[employee])).toMatchObject({written:false});
        expect((await sdk.getDocFromServer(target)).data().linkedPaymentRefs).toEqual(closure.linkedPaymentRefs);
    });
    test.each([false,true])('loan deletion request and concurrent payment preserve history in real employee transaction, reverse=%s',async reverse=>{
        const a=client(),b=client(),other=client(OTHER);
        const original={id:'e1',name:'Fixture',updatedAt:100,loans:[{id:'l1',principal:1000,status:'active',payments:[],updatedAt:100}]};
        const removed={...original,updatedAt:200,loans:[],deletedItemIds:{loans:['l1']}};
        const paid={...original,updatedAt:300,loans:[{...original.loans[0],updatedAt:300,payments:[{id:'a1',amount:250,date:'2026-08-15'}]},
            {id:'independent',principal:500,status:'active',payments:[],updatedAt:300}]};
        await sdk.setDoc(ref(b,'employees'),reverse?paid:removed);
        await sdk.setDoc(ref(other,'employees',OTHER),{...original,name:'Other owner'});
        await a.employees.saveOne(reverse?removed:paid,{mergeRemote:true});
        const result=(await sdk.getDocFromServer(ref(b,'employees'))).data();
        expect(result.deletedItemIds.loans).toContain('l1');
        expect(result.loans.find(l=>l.id==='l1')).toMatchObject({status:'written-off',deletionConflict:{kind:'delete-vs-financial-history'},payments:[{id:'a1',amount:250}]});
        expect(result.loans.find(l=>l.id==='independent').status).toBe('active');
        await a.employees.saveOne(paid,{mergeRemote:true});
        expect((await sdk.getDocFromServer(ref(b,'employees'))).data().loans.find(l=>l.id==='l1')).toEqual(result.loans.find(l=>l.id==='l1'));
        expect((await sdk.getDocFromServer(ref(other,'employees',OTHER))).data().name).toBe('Other owner');
    });
    test.each([false,true])('two real clients merge payments with exact separate credit, reject recorded request after reload, reverse=%s',async reverse=>{
        const a=client(),b=client();
        const base={id:'e1',name:'Fixture',updatedAt:100,loans:[{id:'l1',principal:1000,interestRate:0,startDate:'2026-08-01',status:'active',payments:[],updatedAt:100},
            {id:'l2',principal:500,interestRate:0,startDate:'2026-08-01',status:'active',payments:[],updatedAt:100}]};
        const x=JSON.parse(JSON.stringify(base)),y=JSON.parse(JSON.stringify(base));
        a.loanAccount.recordAccountPayment(x,{amount:700.12,date:'2026-08-15',accountTxId:'request-a'});
        b.loanAccount.recordAccountPayment(y,{amount:600.34,date:'2026-08-16',accountTxId:'request-b'});
        await sdk.setDoc(ref(b,'employees'),reverse?x:y);
        await a.employees.saveOne(reverse?y:x,{mergeRemote:true});
        const stored=(await sdk.getDocFromServer(ref(b,'employees'))).data();
        expect(stored.loans.find(l=>l.id==='l1').status).toBe('paid');
        expect(stored.loans.find(l=>l.id==='l1').payments).toHaveLength(2);
        expect(b.loanAccount.getAccountSummary(stored)).toMatchObject({balance:500,unallocatedCredit:300.46});
        const before=JSON.parse(JSON.stringify(stored));
        expect(()=>b.loanAccount.recordAccountPayment(stored,{amount:100,date:'2026-08-16',accountTxId:'request-a'})).toThrow();
        expect(stored).toEqual(before);
        await a.employees.saveOne(reverse?y:x,{mergeRemote:true});
        const retried=(await sdk.getDocFromServer(ref(b,'employees'))).data();
        expect(b.loanAccount.getAccountSummary(retried)).toMatchObject({balance:500,unallocatedCredit:300.46});
        expect(retried.loans.find(l=>l.id==='l2').payments).toEqual([]);
    });
    test.each([false,true])('payroll contract evidence survives real transaction, stale retry and independent loan, reverse=%s',async reverse=>{
        const a=client(),b=client();
        const base={id:'e1',name:'Fixture',updatedAt:100,loans:[
            {id:'l1',principal:1000,interestRate:0,startDate:'2026-08-01',status:'active',payments:[],updatedAt:100},
            {id:'l2',principal:500,interestRate:0,startDate:'2026-08-01',status:'active',payments:[],updatedAt:100}]};
        const paid=JSON.parse(JSON.stringify(base)),edited=JSON.parse(JSON.stringify(base));
        a.loanAccount.recordDirectPayment(paid,'l1',{id:'p1',amount:300,date:'2026-08-15',source:'payroll',payrollClosureId:'c1'});
        const edit=b.loanAccount.editLoan(edited,'l1',{principal:1500},{at:Date.now()+10000,reason:'offline'});
        await sdk.setDoc(ref(b,'employees'),reverse?edited:paid);
        await a.employees.saveOne(reverse?paid:edited,{mergeRemote:true});
        const first=(await sdk.getDocFromServer(ref(b,'employees'))).data();
        expect(first.loans[0]).toMatchObject({principal:1000,contractConflict:{kind:'payroll-vs-contract-edit',
            candidates:[{principal:1500}],editIds:[edit.id]},payments:[{id:'p1',amount:300}]});
        expect(a.loanAccount.getAccountSummary(first)).toMatchObject({balance:500,suspendedBalance:700});
        await a.employees.saveOne(edited,{mergeRemote:true});
        const retry=(await sdk.getDocFromServer(ref(b,'employees'))).data();
        expect(retry.loans[0]).toEqual(first.loans[0]);
        expect(()=>a.loanAccount.recordDirectPayment(retry,'l1',{amount:100,date:'2026-08-20'})).toThrow();
        a.loanAccount.recordAccountPayment(retry,{amount:250,date:'2026-08-20',accountTxId:'independent'});
        await a.employees.saveOne(retry,{mergeRemote:true});
        const result=(await sdk.getDocFromServer(ref(b,'employees'))).data();
        expect(result.loans[0]).toEqual(first.loans[0]);
        expect(result.loans[1].payments[0].amount).toBe(250);
    });
    test('migration conflict retains legacy authority and confirmed copies; exact retry completes',async()=>{
        const a=client(),b=client();
        const parent=sdk.doc(b.firestore,'users',OWNER,'data','current');
        const e1={id:'e1',name:'first',updatedAt:100},e2={id:'e2',name:'legacy',updatedAt:100},newer={id:'e2',name:'newer',updatedAt:200};
        const old={schemaVersion:1,employees:[e1,e2],positions:[],leaders:[],settings:{localUpdatedAt:100,theme:'dark'}};
        await sdk.setDoc(parent,old);
        const other=sdk.doc(b.firestore,'users',OWNER,'employees','e2');
        await sdk.setDoc(other,newer);
        await expect(a.service.migrateIfNeeded(old)).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(parent)).data()).toEqual(old);
        expect((await sdk.getDocFromServer(ref(b,'employees'))).data()).toEqual(e1);
        expect((await sdk.getDocFromServer(other)).data()).toEqual(newer);
        const backups=await sdk.getDocsFromServer(sdk.collection(b.firestore,'users',OWNER,'snapshots'));
        expect(backups.docs.some(d=>d.data().metadata?.reason==='pre-migration-v4'&&d.data().state?.schemaVersion===1)).toBe(true);
        const reviewed={...old,employees:[e1,newer]};
        await sdk.setDoc(parent,reviewed);
        expect(await a.service.migrateIfNeeded(reviewed)).toEqual({migrated:true,count:2});
        expect((await sdk.getDocFromServer(parent)).data()).toMatchObject({schemaVersion:4,employees:[e1,newer]});
        expect((await sdk.getDocFromServer(other)).data()).toEqual(newer);
    });
    test('concurrent legacy edit during schema-marker transaction forces a safe retry rejection',async()=>{
        const a=client(),b=client();
        const target=sdk.doc(b.firestore,'users',OWNER,'data','current');
        const original={schemaVersion:1,employees:[{id:'e1',name:'first',updatedAt:100}],positions:[],leaders:[],settings:{localUpdatedAt:100,theme:'dark'}};
        const peer={...original,employees:[...original.employees,{id:'e2',name:'peer',updatedAt:200}]};
        await sdk.setDoc(target,original);
        let attempts=0;
        a.fb.__hooks.afterTransactionGet=async({path,attempt})=>{
            if(path!==target.path)return;
            attempts=attempt;
            if(attempt===1)await sdk.setDoc(target,peer);
        };
        await expect(a.service.migrateIfNeeded(original)).rejects.toMatchObject({code:'failed-precondition'});
        expect(attempts).toBeGreaterThan(1);
        expect((await sdk.getDocFromServer(target)).data()).toEqual(peer);
    });
    test('snapshot actual SDK roundtrip preserves main data and compressed unicode',async()=>{
        const a=client();
        const original={employees:[{id:'e1',name:'Ñandú',notes:'漢'.repeat(420000)}],positions:[],leaders:[],attendance:{'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',hoursWorked:8}},settings:{schemaVersion:4}};
        const id=await a.service.createSnapshot(original,'pre-restore','pre-restore');
        const result=await a.service.getSnapshot(id);
        expect(result.state).toEqual(original);
        expect(result.metadata.isProtected).toBe(true);
    });
    test('chunked snapshot actual SDK preserves data; missing or mislabelled chunk rejects restore',async()=>{
        const a=client();
        const {randomBytes}=require('node:crypto');
        const original={employees:[{id:'e1',name:'Fixture'}],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}};
        // Individually small fields; enough incompressible data to force chunks.
        for(let i=0;i<12;i++)original.employees[0]['fixture'+i]=randomBytes(90000).toString('base64');
        const id=await a.service.createSnapshot(original,'pre-restore','pre-restore');
        const manifest=sdk.doc(a.firestore,'users',OWNER,'snapshots',id);
        const info=(await sdk.getDocFromServer(manifest)).data();
        expect(info.encoding).toBe('gzip-base64-chunked');expect(info.chunkCount).toBeGreaterThan(1);
        expect((await a.service.getSnapshot(id)).state).toEqual(original);
        const chunk=sdk.doc(a.firestore,'users',OWNER,'snapshots',id+'__chunk_0');
        const part=(await sdk.getDocFromServer(chunk)).data();
        await sdk.setDoc(chunk,{...part,snapshotId:'wrong'});
        await expect(a.service.getSnapshot(id)).rejects.toMatchObject({code:'failed-precondition'});
        await sdk.deleteDoc(chunk);
        await expect(a.service.getSnapshot(id)).rejects.toMatchObject({code:'failed-precondition'});
    });
    test('snapshot manifest read under ABA never returns old data',async()=>{
        const a=client(),b=client(OTHER);
        const id=await a.service.createSnapshot({employees:[],positions:[],leaders:[],attendance:{}},'pre-restore','pre-restore');
        a.fb.__hooks.afterGetDoc=async()=>{a.fb.__useDevice({firestore:b.firestore,uid:OTHER});a.fb.__useDevice({firestore:a.firestore,uid:OWNER});};
        await expect(a.service.getSnapshot(id)).rejects.toMatchObject({code:'unauthenticated'});
    });
    test('progressive outbox with real SDK restores independent cash branch, survives local reopen and never resends receipts',async()=>{
        const {IDBFactory,IDBKeyRange}=require('fake-indexeddb');
        globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
        const b=client();
        const a=client();
        let local,sync;
        // Load the real outbox and IDB, sharing this same client's SDK/auth
        // shim; local storage is synthetic, remote Firestore is real emulator.
        jest.isolateModules(()=>{
            const fb=require('../../modules/data/firebase.js');
            fb.__useDevice({firestore:a.firestore,uid:OWNER});
            local=require('../../modules/services/IndexedDBService.js').indexedDBService;
            sync=require('../../modules/services/MainSyncStore.js').MainSyncStore;
            const context=require('../../modules/services/WriterAuthContext.js');
            const cash=require('../../modules/services/PettyCashRepository.js').PettyCashRepository;
            local.dbName='restore-plan-emulator-'+serial;
            a.planGuards={hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,requireVerifiedOwner:true,
                captureEntityContext:context.captureWriterAuth,isEntityContextCurrent:context._isCapturedAuthCurrent,
                saveRestoreCash:jest.fn((col,record,fence)=>cash[col].saveRestoreExact(record,fence)),onCloudResult:jest.fn()};
        });
        const ownerKey='asistencia_local_owner_uid',oldOwner=localStorage.getItem(ownerKey);
        localStorage.setItem(ownerKey,OWNER);
        try{
            const project=id=>({id,name:'Fixture '+id});
            const period=id=>({id:'per-'+id,projectId:id});
            const movement=id=>({id:'mov-'+id,projectId:id,periodId:'per-'+id,amount:123.45});
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'projects','A'),{...project('A'),name:'remote different'});
            const rows=['A','B'].flatMap(id=>[
                {kind:'restoreCash',col:'movements',record:movement(id)},
                {kind:'restoreCash',col:'periods',record:period(id)},
                {kind:'restoreCash',col:'projects',record:project(id)}]);
            const receipt=await local.enqueueRestoreBatch(rows,OWNER,'progressive-real');
            await sync.flush(a.planGuards);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'projects','A'))).data().name).toBe('remote different');
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'pettyCash','mov-A'))).exists()).toBe(false);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'pettyCash','mov-B'))).data()).toEqual(movement('B'));
            expect(a.planGuards.saveRestoreCash.mock.calls.map(([,row])=>row.id)).toEqual(['A','B','per-B','mov-B']);
            local.db.close();local.db=null;local.isInitialized=false;await local.init();
            expect(await sync.getRestoreProgress(receipt.restoreId,OWNER)).toMatchObject({verified:true,total:6,confirmed:3,review:1,blocked:2,complete:false});
            await sync.flush(a.planGuards);
            expect(a.planGuards.saveRestoreCash).toHaveBeenCalledTimes(4);
        }finally{
            local.db?.close();if(oldOwner===null)localStorage.removeItem(ownerKey);else localStorage.setItem(ownerKey,oldOwner);
        }
    });
    test('isolated local employee conflict keeps original and candidate; real SDK recovers independent employee and payroll closure',async()=>{
        const {IDBFactory,IDBKeyRange}=require('fake-indexeddb');
        globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
        const a=client(),b=client();
        let local,sync,g;
        jest.isolateModules(()=>{
            const fb=require('../../modules/data/firebase.js');
            fb.__useDevice({firestore:a.firestore,uid:OWNER});
            local=require('../../modules/services/IndexedDBService.js').indexedDBService;
            sync=require('../../modules/services/MainSyncStore.js').MainSyncStore;
            const context=require('../../modules/services/WriterAuthContext.js');
            const service=require('../../modules/services/FirebaseService.js').default;
            const payroll=require('../../modules/features/payroll/PayrollClosureRepository.js').PayrollClosureRepository;
            require('../../modules/config/FeatureFlags.js').setProjectsEnabled(false);
            local.dbName='restore-b2-emulator-'+serial;
            g={hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,requireVerifiedOwner:true,
                captureEntityContext:context.captureWriterAuth,isEntityContextCurrent:context._isCapturedAuthCurrent,
                saveRestoreEntities:jest.fn((e,p,l,v,c,progress,review,fence)=>service.saveEntities(e,p,l,v,c,progress,review,fence,true)),
                saveRestoreSettings:(settings,fence,mirror)=>service.saveRestoreSettings(settings,fence,mirror),
                saveRestorePayroll:jest.fn((closure,fence,evidence)=>payroll.saveRestoreExact(closure,fence,evidence)),
                onCloudResult:jest.fn()};
        });
        const ownerKey='asistencia_local_owner_uid',oldOwner=localStorage.getItem(ownerKey);
        localStorage.setItem(ownerKey,OWNER);
        // Jest's Node VM exposes structuredClone from a different realm.
        // All fixture values are JSON records; clone in this realm so the
        // real SDK receives ordinary arrays, as in a browser.
        const originalClone=globalThis.structuredClone;
        globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
        try{
            const person=(id,amount)=>({id,name:'Fixture '+id,updatedAt:2000,loans:[{id:'l',principal:1000,interestRate:0,status:'active',startDate:'2026-08-01',payments:[{id:'p',amount,date:'2026-08-15'}]}]});
            const existing=person('a',900),candidate=person('a',250),safe=person('b',100);
            const closure=(id,amount,end)=>{
                const opts={periodStart:'2026-08-01',periodEnd:end,closedAt:100,
                    rows:[{_employeeId:id,_number:id,_employeeName:'Fixture',_brutoOriginal:1000,_loans:amount,monto:1000-amount}],
                    paymentRefs:[{employeeId:id,loanId:'l',paymentId:'p'}]};
                return a.buildClosure({...opts,fingerprint:JSON.stringify(a.closureSnapshot(opts))});
            };
            const dependent=closure('a',250,'2026-08-15'),independent=closure('b',100,'2026-08-16');
            await local.update('employees',existing);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'employees','a'),existing);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'data','current'),{schemaVersion:4,settings:{schemaVersion:4}});
            const snapshot={employees:[candidate,safe],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}};
            const options={restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreConflictPolicy:'isolate',
                restoreFinancialSurface:{payrollClosures:[dependent,independent]}};
            const receipt=await sync.enqueueRestoreBatch(snapshot,{enabled:false},OWNER,{state:snapshot,options});
            await sync.flush(g);
            const storedA=(await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','a'))).data();
            expect(storedA.loans[0].payments[0].amount).toBe(900);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','b'))).data().loans[0].payments[0].amount).toBe(100);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',dependent.id))).exists()).toBe(false);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',independent.id))).exists()).toBe(true);
            const row=(await local.getAll('mainSyncOutbox')).find(r=>r.employees?.[0]?.id==='a');
            expect(row.restoreConflictEvidence.original.loans[0].payments[0].amount).toBe(900);
            expect(row.employees[0].loans[0].payments[0].amount).toBe(250);
            expect(await sync.recordRestoreDecision(receipt.restoreId,row.restoreIndex,OWNER,1,'exclude','synthetic review')).toBe(true);
            local.db.close();local.db=null;local.isInitialized=false;await local.init();
            expect(await sync.getRestoreProgress(receipt.restoreId,OWNER)).toMatchObject({verified:true,excluded:1,complete:false});
            const calls=g.saveRestorePayroll.mock.calls.length;await sync.flush(g);
            expect(g.saveRestorePayroll).toHaveBeenCalledTimes(calls);
        }finally{
            globalThis.structuredClone=originalClone;
            local.db?.close();if(oldOwner===null)localStorage.removeItem(ownerKey);else localStorage.setItem(ownerKey,oldOwner);
        }
    });
    test('exact resume rejects remote divergence without certifying dependent closure',async()=>{
        const {IDBFactory,IDBKeyRange}=require('fake-indexeddb');
        globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
        const a=client(),b=client();
        let local,sync,g;
        jest.isolateModules(()=>{
            const fb=require('../../modules/data/firebase.js');
            fb.__useDevice({firestore:a.firestore,uid:OWNER});
            local=require('../../modules/services/IndexedDBService.js').indexedDBService;
            sync=require('../../modules/services/MainSyncStore.js').MainSyncStore;
            const context=require('../../modules/services/WriterAuthContext.js');
            const service=require('../../modules/services/FirebaseService.js').default;
            const payroll=require('../../modules/features/payroll/PayrollClosureRepository.js').PayrollClosureRepository;
            require('../../modules/config/FeatureFlags.js').setProjectsEnabled(false);
            local.dbName='restore-b2-resume-emulator-'+serial;
            g={hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,requireVerifiedOwner:true,
                captureEntityContext:context.captureWriterAuth,isEntityContextCurrent:context._isCapturedAuthCurrent,
                saveRestoreEntities:jest.fn((e,p,l,v,c,progress,review,fence)=>service.saveEntities(e,p,l,v,c,progress,review,fence,true)),
                saveRestoreSettings:(settings,fence,mirror)=>service.saveRestoreSettings(settings,fence,mirror),
                saveRestorePayroll:jest.fn((closure,fence,evidence)=>payroll.saveRestoreExact(closure,fence,evidence)),
                onCloudResult:jest.fn()};
        });
        const ownerKey='asistencia_local_owner_uid',oldOwner=localStorage.getItem(ownerKey);
        localStorage.setItem(ownerKey,OWNER);
        // Jest's Node VM exposes structuredClone from a different realm.
        // All fixture values are JSON records; clone in this realm so the
        // real SDK receives ordinary arrays, as in a browser.
        const originalClone=globalThis.structuredClone;
        globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
        try{
            const person=(id,amount)=>({id,name:'Fixture '+id,updatedAt:2000,loans:[{id:'l',principal:1000,interestRate:0,status:'active',startDate:'2026-08-01',payments:[{id:'p',amount,date:'2026-08-15'}]}]});
            const existing=person('a',900),candidate=person('a',250),safe=person('b',100);
            const closure=(id,amount,end)=>{
                const opts={periodStart:'2026-08-01',periodEnd:end,closedAt:100,
                    rows:[{_employeeId:id,_number:id,_employeeName:'Fixture',_brutoOriginal:1000,_loans:amount,monto:1000-amount}],
                    paymentRefs:[{employeeId:id,loanId:'l',paymentId:'p'}]};
                return a.buildClosure({...opts,fingerprint:JSON.stringify(a.closureSnapshot(opts))});
            };
            const dependent=closure('a',250,'2026-08-15'),independent=closure('b',100,'2026-08-16');
            await local.update('employees',existing);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'employees','a'),existing);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'data','current'),{schemaVersion:4,settings:{schemaVersion:4}});
            const snapshot={employees:[candidate,safe],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}};
            const options={restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreConflictPolicy:'isolate',
                restoreFinancialSurface:{payrollClosures:[dependent,independent]}};
            const receipt=await sync.enqueueRestoreBatch(snapshot,{enabled:false},OWNER,{state:snapshot,options});
            await sync.flush(g);
            const storedA=(await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','a'))).data();
            expect(storedA.loans[0].payments[0].amount).toBe(900);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','b'))).data().loans[0].payments[0].amount).toBe(100);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',dependent.id))).exists()).toBe(false);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',independent.id))).exists()).toBe(true);
            const row=(await local.getAll('mainSyncOutbox')).find(r=>r.employees?.[0]?.id==='a');
            expect(row.restoreConflictEvidence.original.loans[0].payments[0].amount).toBe(900);
            expect(row.employees[0].loans[0].payments[0].amount).toBe(250);
            const closureRow=(await local.getAll('mainSyncOutbox')).find(r=>r.closure?.id===dependent.id);
            const decide=target=>sync.recordRestoreDecision(receipt.restoreId,target.restoreIndex,OWNER,1,'resume-exact','synthetic explicit reconciliation');
            expect(await decide(row)).toBe(false);
            expect(await decide(closureRow)).toBe(false);
            // Synthetic external authorized reconciliation, not the restore API.
            await local.update('employees',candidate);
            expect(await decide(row)).toBe(true);
            await sync.flush(g);
            // The remote original is still divergent: no false ACK and no overwrite.
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','a'))).data().loans[0].payments[0].amount).toBe(900);
            expect((await local.get('mainSyncOutbox',row.key)).status).not.toBe('confirmed');
            expect(await decide(closureRow)).toBe(false);
            // The rejected row retains its evidence and is not revived by retry.
            expect(await sync.requeueDeadEntries(OWNER)).toBe(0);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',dependent.id))).exists()).toBe(false);
        }finally{
            globalThis.structuredClone=originalClone;
            local.db?.close();if(oldOwner===null)localStorage.removeItem(ownerKey);else localStorage.setItem(ownerKey,oldOwner);
        }
    });
    test('exact reconciled employee and dependent closure resume across real SDK and local reopen',async()=>{
        const {IDBFactory,IDBKeyRange}=require('fake-indexeddb');
        globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
        const a=client(),b=client();
        let local,sync,g;
        jest.isolateModules(()=>{
            const fb=require('../../modules/data/firebase.js');
            fb.__useDevice({firestore:a.firestore,uid:OWNER});
            local=require('../../modules/services/IndexedDBService.js').indexedDBService;
            sync=require('../../modules/services/MainSyncStore.js').MainSyncStore;
            const context=require('../../modules/services/WriterAuthContext.js');
            const service=require('../../modules/services/FirebaseService.js').default;
            const payroll=require('../../modules/features/payroll/PayrollClosureRepository.js').PayrollClosureRepository;
            require('../../modules/config/FeatureFlags.js').setProjectsEnabled(false);
            local.dbName='restore-b2-success-emulator-'+serial;
            g={hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,requireVerifiedOwner:true,
                captureEntityContext:context.captureWriterAuth,isEntityContextCurrent:context._isCapturedAuthCurrent,
                saveRestoreEntities:jest.fn((e,p,l,v,c,progress,review,fence)=>service.saveEntities(e,p,l,v,c,progress,review,fence,true)),
                saveRestoreSettings:(settings,fence,mirror)=>service.saveRestoreSettings(settings,fence,mirror),
                saveRestoreDaily:jest.fn((date,records,scope,fence,options)=>service.saveRestoreDaily(date,records,scope,fence,options)),
                saveRestorePayroll:jest.fn((closure,fence,evidence)=>payroll.saveRestoreExact(closure,fence,evidence)),
                onCloudResult:jest.fn()};
        });
        const ownerKey='asistencia_local_owner_uid',oldOwner=localStorage.getItem(ownerKey);
        localStorage.setItem(ownerKey,OWNER);
        // Jest's Node VM exposes structuredClone from a different realm.
        // All fixture values are JSON records; clone in this realm so the
        // real SDK receives ordinary arrays, as in a browser.
        const originalClone=globalThis.structuredClone;
        globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
        try{
            const person=(id,amount)=>({id,name:'Fixture '+id,updatedAt:2000,loans:[{id:'l',principal:1000,interestRate:0,status:'active',startDate:'2026-08-01',payments:[{id:'p',amount,date:'2026-08-15'}]}]});
            const existing=person('a',900),candidate=person('a',250),safe=person('b',100);
            const closure=(id,amount,end)=>{
                const opts={periodStart:'2026-08-01',periodEnd:end,closedAt:100,
                    rows:[{_employeeId:id,_number:id,_employeeName:'Fixture',_brutoOriginal:1000,_loans:amount,monto:1000-amount}],
                    paymentRefs:[{employeeId:id,loanId:'l',paymentId:'p'}]};
                return a.buildClosure({...opts,fingerprint:JSON.stringify(a.closureSnapshot(opts))});
            };
            const dependent=closure('a',250,'2026-08-15'),independent=closure('b',100,'2026-08-16');
            await local.update('employees',existing);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'employees','a'),existing);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'data','current'),{schemaVersion:4,settings:{schemaVersion:4}});
            const snapshot={employees:[candidate,safe],positions:[],leaders:[],attendance:{'a-2026-08-15':{employeeId:'a',date:'2026-08-15',hoursWorked:8,updatedAt:100},'b-2026-08-16':{employeeId:'b',date:'2026-08-16',hoursWorked:9,updatedAt:100}},settings:{schemaVersion:4}};
            const options={restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreConflictPolicy:'isolate',
                restoreFinancialSurface:{payrollClosures:[dependent,independent]}};
            const receipt=await sync.enqueueRestoreBatch(snapshot,{enabled:false},OWNER,{state:snapshot,options});
            await sync.flush(g);
            const storedA=(await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','a'))).data();
            expect(storedA.loans[0].payments[0].amount).toBe(900);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'employees','b'))).data().loans[0].payments[0].amount).toBe(100);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',dependent.id))).exists()).toBe(false);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',independent.id))).exists()).toBe(true);
            const row=(await local.getAll('mainSyncOutbox')).find(r=>r.employees?.[0]?.id==='a');
            expect(row.restoreConflictEvidence.original.loans[0].payments[0].amount).toBe(900);
            expect(row.employees[0].loans[0].payments[0].amount).toBe(250);
            const closureRow=(await local.getAll('mainSyncOutbox')).find(r=>r.closure?.id===dependent.id);
            const decide=target=>sync.recordRestoreDecision(receipt.restoreId,target.restoreIndex,OWNER,1,'resume-exact','synthetic explicit reconciliation');
            expect(await decide(row)).toBe(false);
            await local.update('employees',candidate);
            await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'employees','a'),candidate);
            expect(await decide(row)).toBe(true);
            expect(await decide(closureRow)).toBe(false);
            await sync.flush(g);
            expect(await local.get('mainSyncOutbox',row.key)).toMatchObject({status:'confirmed',restoreResolution:{original:existing,candidate}});
            expect(await decide(closureRow)).toBe(true);
            const daily=(await local.getAll('mainSyncOutbox')).find(r=>r.kind==='daily'&&r.dateKey==='2026-08-15');
            expect(await decide(daily)).toBe(true);
            expect(await local.get('attendance','a-2026-08-15')).toMatchObject({hoursWorked:8});
            local.db.close();local.db=null;local.isInitialized=false;await local.init();
            await sync.flush(g);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',dependent.id))).exists()).toBe(true);
            expect(await sync.confirmRestoreOperation(receipt.restoreId,OWNER)).toBe(true);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'attendance','2026-08-15'))).data().records['a-2026-08-15'].hoursWorked).toBe(8);
            expect(g.saveRestoreDaily.mock.calls.map(args=>args[0])).toEqual(['2026-08-16','2026-08-15']);
            expect(g.saveRestoreDaily.mock.calls[1][4]).toEqual({exact:true});
            expect(g.saveRestorePayroll.mock.calls.map(args=>args[0].id)).toEqual([independent.id,dependent.id]);
            const calls=g.saveRestorePayroll.mock.calls.length;await sync.flush(g);
            expect(g.saveRestorePayroll).toHaveBeenCalledTimes(calls);
            expect(await local.get('mainSyncOutbox',row.key)).toMatchObject({restoreDecision:{kind:'resume-exact'},restoreResolution:{original:existing,candidate}});
        }finally{
            globalThis.structuredClone=originalClone;
            local.db?.close();if(oldOwner===null)localStorage.removeItem(ownerKey);else localStorage.setItem(ownerKey,oldOwner);
        }
    });
    test('real remote payroll detail cannot change protected local closure; independent detail remains importable',async()=>{
        const {IDBFactory,IDBKeyRange}=require('fake-indexeddb');
        globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
        const a=client(),b=client();
        let local,sync,queue,g;
        jest.isolateModules(()=>{
            const fb=require('../../modules/data/firebase.js');fb.__useDevice({firestore:a.firestore,uid:OWNER});
            local=require('../../modules/services/IndexedDBService.js').indexedDBService;
            sync=require('../../modules/features/payroll/PayrollClosureSync.js').payrollClosureSync;
            queue=require('../../modules/services/MainSyncStore.js').MainSyncStore;
            const context=require('../../modules/services/WriterAuthContext.js');
            const payroll=require('../../modules/features/payroll/PayrollClosureRepository.js').PayrollClosureRepository;
            require('../../modules/config/FeatureFlags.js').setProjectsEnabled(false);
            local.dbName='restore-c1-payroll-'+serial;
            g={hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,requireVerifiedOwner:true,
                captureEntityContext:context.captureWriterAuth,isEntityContextCurrent:context._isCapturedAuthCurrent,
                saveRestorePayroll:(closure,fence,evidence)=>payroll.saveRestoreExact(closure,fence,evidence),onCloudResult:jest.fn()};
        });
        const ownerKey='asistencia_local_owner_uid',oldOwner=localStorage.getItem(ownerKey);
        localStorage.setItem(ownerKey,OWNER);
        const originalClone=globalThis.structuredClone;
        globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
        try{
            const make=(id,end)=>{
                const opts={periodStart:'2026-08-01',periodEnd:end,closedAt:100,
                    rows:[{_employeeId:id,_number:id,_employeeName:'Fixture',_brutoOriginal:1000,_loans:0,monto:1000}]};
                return a.buildClosure({...opts,fingerprint:JSON.stringify(a.closureSnapshot(opts))});
            };
            const protectedClosure=make('a','2026-08-15'),independent=make('b','2026-08-16');
            const voided=b.voidClosure(protectedClosure,{voidedAt:200,voidedBy:'fixture',voidReason:'Fixture'});
            await local.update('payrollClosures',protectedClosure);
            const receipt=await local.enqueueRestoreBatch([{kind:'restorePayroll',closure:protectedClosure}],OWNER,'c1-payroll');
            await b.payroll.saveRestoreExact(voided,()=>true);
            await b.payroll.saveRestoreExact(independent,()=>true);
            await expect(sync.pullDetail(protectedClosure.id)).rejects.toMatchObject({name:'PayrollClosureConflictError'});
            expect(await local.get('payrollClosures',protectedClosure.id)).toEqual(protectedClosure);
            await sync.pullDetail(independent.id);
            expect(await local.get('payrollClosures',independent.id)).toMatchObject({status:'closed'});
            expect(await queue.confirmRestoreOperation(receipt.restoreId,OWNER)).toBe(false);
            // The real remote writer must reject the divergent remote revision.
            await queue.flush(g);
            expect(await queue.confirmRestoreOperation(receipt.restoreId,OWNER)).toBe(false);
            expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',protectedClosure.id))).data().status).toBe('voided');
        }finally{
            globalThis.structuredClone=originalClone;
            local.db?.close();if(oldOwner===null)localStorage.removeItem(ownerKey);else localStorage.setItem(ownerKey,oldOwner);
        }
    });
    test('remote employee snapshot projection preserves durable recovery and independently shows safe cloud employee',async()=>{
        const {IDBFactory,IDBKeyRange}=require('fake-indexeddb');
        globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
        const a=client(),b=client();
        let local,merge;
        jest.isolateModules(()=>{
            require('../../modules/data/firebase.js').__useDevice({firestore:a.firestore,uid:OWNER});
            local=require('../../modules/services/IndexedDBService.js').indexedDBService;
            merge=require('../../modules/services/EmployeesIncomingMerge.js').mergeIncomingEmployees;
            local.dbName='restore-c1-projection-'+serial;
        });
        const ownerKey='asistencia_local_owner_uid',oldOwner=localStorage.getItem(ownerKey);
        localStorage.setItem(ownerKey,OWNER);
        try{
            const person=(id,amount)=>({id,name:'Fixture '+id,updatedAt:2000,loans:[{id:'l',principal:1000,interestRate:0,status:'active',startDate:'2026-08-01',payments:[{id:'p',amount,date:'2026-08-15'}]}]});
            const original=person('a',900),candidate=person('a',250),safe=person('b',100),missing=person('c',200);
            await local.update('employees',original);
            await local.enqueueRestoreBatch([{kind:'entities',employees:[candidate,missing],positions:[],leaders:[],schemaVersion:4}],OWNER,'projection-real');
            for(const row of [candidate,safe,missing])await sdk.setDoc(sdk.doc(b.firestore,'users',OWNER,'employees',row.id),row);
            const snapshot=await sdk.getDocsFromServer(sdk.collection(a.firestore,'users',OWNER,'employees'));
            const remote=snapshot.docs.map(doc=>doc.data());
            let projected;
            await local.withRemoteRestoreProjection(['employees'],p=>{projected=p.entities('employees',[candidate,missing],remote,merge);});
            expect(projected.find(e=>e.id==='a').loans[0].payments[0].amount).toBe(900);
            expect(projected.find(e=>e.id==='b').loans[0].payments[0].amount).toBe(100);
            expect(projected.some(e=>e.id==='c')).toBe(false);
            expect(await local.get('employees','a')).toEqual(original);
            expect(await local.get('employees','c')).toBeUndefined();
        }finally{
            local.db?.close();if(oldOwner===null)localStorage.removeItem(ownerKey);else localStorage.setItem(ownerKey,oldOwner);
        }
    });
    test('financial restore cash writer is idempotent, checks parent relations and rejects divergent amounts',async()=>{
        const a=client(),b=client();
        const p={id:'pc1',name:'Fixture'},period={id:'period1',projectId:p.id};
        const movement={id:'m1',projectId:p.id,periodId:period.id,amount:350,updatedAt:1000};
        await expect(a.cash.movements.saveRestoreExact(movement,()=>true)).rejects.toMatchObject({code:'failed-precondition'});
        await a.cash.projects.saveRestoreExact(p,()=>true);
        await a.cash.periods.saveRestoreExact(period,()=>true);
        await a.cash.movements.saveRestoreExact(movement,()=>true);
        await a.cash.movements.saveRestoreExact(movement,()=>true);
        const target=sdk.doc(b.firestore,'users',OWNER,'pettyCash','m1');
        expect((await sdk.getDocFromServer(target)).data()).toEqual(movement);
        await expect(a.cash.movements.saveRestoreExact({...movement,amount:999,updatedAt:2000},()=>true)).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(target)).data().amount).toBe(350);
    });
    test('financial restore cash writer aborts when the fence is lost during the read',async()=>{
        const a=client(),b=client();
        let current=true;
        a.fb.__hooks.afterTransactionGet=async()=>{current=false;};
        await expect(a.cash.projects.saveRestoreExact({id:'pc1',name:'Fixture'},()=>current)).rejects.toMatchObject({code:'aborted'});
        expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'projects','pc1'))).exists()).toBe(false);
    });
    test('financial restore payroll cannot confirm an older closed revision over a voided closure',async()=>{
        const a=client(),b=client();
        const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,rows:[{_employeeId:'e1',_number:'1',_employeeName:'Fixture',_brutoOriginal:1000,_loans:250,monto:750}]};
        const closure=a.buildClosure({...opts,fingerprint:JSON.stringify(a.closureSnapshot(opts))});
        await a.payroll.saveRestoreExact(closure,()=>true);
        await a.payroll.saveRestoreExact(closure,()=>true);
        const voided=a.voidClosure(closure,{voidedAt:200,voidedBy:'fixture',voidReason:'Fixture'});
        await a.payroll.saveRestoreExact(voided,()=>true);
        await expect(a.payroll.saveRestoreExact(closure,()=>true)).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(sdk.doc(b.firestore,'users',OWNER,'payrollClosures',closure.id))).data().status).toBe('voided');
    });
    test('resumed attendance exact remote writer preserves older divergent record and never partially writes a group',async()=>{
        const a=client(),b=client(),date='2026-08-15',scope={enabled:false};
        const old={employeeId:'a',date,hoursWorked:10,updatedAt:100};
        const incoming={...old,hoursWorked:8,updatedAt:200};
        const independent={employeeId:'b',date,hoursWorked:9,updatedAt:200};
        const target=sdk.doc(b.firestore,'users',OWNER,'attendance',date);
        await sdk.setDoc(target,{date,records:{a:old}});
        await expect(a.service.saveRestoreDaily(date,{b:independent,a:incoming},scope,()=>true,{exact:true})).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(target)).data().records).toEqual({a:old});
        await a.service.saveRestoreDaily(date,{b:independent,a:old},scope,()=>true,{exact:true});
        await a.service.saveRestoreDaily(date,{b:independent,a:old},scope,()=>true,{exact:true});
        expect((await sdk.getDocFromServer(target)).data().records).toEqual({a:old,b:independent});
    });
    test('strict multi-project recovery preserves remote-only records and rejects a newer conflicting record',async()=>{
        const a=client(),b=client();
        const target=sdk.doc(b.firestore,'users',OWNER,'attendance','2026-12-01');
        const record=(employeeId,projectId,hoursWorked,updatedAt)=>({employeeId,projectId,hoursWorked,updatedAt,date:'2026-12-01'});
        const one=record('e1','p1',8,2000),two=record('e2','p2',9,2000),extra=record('e3','p3',7,3000);
        const scope=projectId=>({enabled:true,projectId,defaultProjectId:'p1'});
        await sdk.setDoc(target,{date:'2026-12-01',records:{e3:extra}});
        await a.service.saveRestoreDaily('2026-12-01',{e1:one},scope('p1'),()=>true);
        await a.service.saveRestoreDaily('2026-12-01',{e2:two},scope('p2'),()=>true);
        expect((await sdk.getDocFromServer(target)).data().records).toEqual({e1:one,e2:two,e3:extra});
        await sdk.updateDoc(target,{'records.e2':{...two,hoursWorked:10,updatedAt:4000}});
        await expect(a.service.saveRestoreDaily('2026-12-01',{e2:two},scope('p2'),()=>true)).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(target)).data().records.e2.hoursWorked).toBe(10);
    });
    test('strict restore settings and mirror reject newer remote values, preserving unrelated data',async()=>{
        const a=client(),b=client();
        const parent=sdk.doc(b.firestore,'users',OWNER,'data','current'),settings=sdk.doc(b.firestore,'users',OWNER,'data','settings');
        const old={schemaVersion:4,localUpdatedAt:1000,theme:'old'},restored={...old,localUpdatedAt:2000,theme:'restored'};
        await sdk.setDoc(parent,{schemaVersion:4,settings:old,untouched:{fixture:true}});
        await sdk.setDoc(settings,{settings:old});
        await a.service.saveRestoreSettings(restored,()=>true,false);
        await a.service.saveRestoreSettings(restored,()=>true,true);
        expect((await sdk.getDocFromServer(parent)).data()).toMatchObject({settings:restored,untouched:{fixture:true}});
        await sdk.setDoc(settings,{settings:{...restored,localUpdatedAt:3000,theme:'peer'}});
        await expect(a.service.saveRestoreSettings(restored,()=>true,false)).rejects.toMatchObject({code:'failed-precondition'});
        expect((await sdk.getDocFromServer(settings)).data().settings.theme).toBe('peer');
    });
    test('cross-account write denied by real rules',async()=>{
        const a=client(),b=client(OTHER);
        await sdk.setDoc(ref(a,'employees'),value('protected'));
        await expect(sdk.setDoc(ref(b,'employees'),value('wrong'))).rejects.toMatchObject({code:'permission-denied'});
        expect((await sdk.getDocFromServer(ref(a,'employees'))).data().name).toBe('protected');
    });
});
