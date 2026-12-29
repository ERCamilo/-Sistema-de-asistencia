/**
 * Real Firestore transaction regression for concurrent payroll cancellation and
 * consolidation conversion. All writes target a synthetic loopback project.
 */
const fs = require('node:fs');
const path = require('node:path');
const HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const suite = HOST ? describe : describe.skip;
const PROJECT = 'demo-sa-payroll-consolidation-conflict';
const UID = 'synthetic-payroll-owner';
const WORK = 'synthetic-work';
const clone = value => JSON.parse(JSON.stringify(value));
let sdk, apps;
if (HOST) {
    if (!/^127\.0\.0\.1:\d+$/.test(HOST)) throw Error('Solo emulador local');
    sdk = require('firebase/firestore');
    apps = require('firebase/app');
    globalThis.__SA_FIRESTORE_SDK__ = sdk;
    sdk.setLogLevel('silent');
}
if (!globalThis.localStorage) {
    const values = new Map();
    globalThis.localStorage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: key => values.delete(key), clear: () => values.clear()
    };
}
const {createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions} = require('../../modules/features/loans/LoansService.js');
const {getAccountSummary} = require('../../modules/features/loans/LoanAccount.js');
const {undoConsolidation, restoreConsolidation} = require('../../modules/features/loans/LoanConsolidationUndo.js');
const {buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, listPayrollLoanSettlementBatches,
    undoPayrollLoanSettlementBatch} = require('../../modules/features/payroll/PayrollLoanSettlement.js');
const {buildPayrollClosure, buildPayrollClosureSnapshot} = require('../../modules/features/payroll/PayrollClosure.js');
const {unpackEmployeeFingerprints} = require('../../modules/services/EmployeeFingerprintCodec.js');

function at(ms, operation) {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(ms);
    try { return operation(); } finally { spy.mockRestore(); }
}
function make(id) {
    return at(100000, () => {
        const employee = {id, number:'7', name:'Empleado sintético', projectId:WORK, loans:[], updatedAt:1};
        const a = createLoan(employee, {principal:1000,interestRate:10,startDate:'2026-08-02'});
        const b = createLoan(employee, {principal:500,interestRate:0,startDate:'2026-08-05'});
        a.createdAt=1; b.createdAt=2;
        const {consolidatedLoan:c} = consolidateLoans(employee, {loanIds:[a.id,b.id],installmentCount:1,interestRate:5,startDate:'2026-08-10'});
        const selectedCharges = getPayrollDeductionOptions(c, '2026-08-23').slice(0,1);
        const amount = selectedCharges.reduce((sum, charge) => sum + charge.amount, 0);
        const rows = [{id:7,nombre:employee.name,monto:5000-amount,_brutoOriginal:5000,_bonuses:0,_deductions:0,
            _loans:amount,_employeeId:id,_employeeName:employee.name,_number:'7',_invalidLoanNet:false,
            _loanDetails:[{loanId:c.id,concept:c.concept,balance:getBalance(c),selectedAmount:amount,selectedCharges}]}];
        const periodStart='2026-08-01', periodEnd='2026-08-23';
        const batch=buildPayrollLoanSettlementBatch({employees:[employee],periodStart,periodEnd,createdAt:100000,recordedBy:'op',rows});
        const opts={projectId:WORK,periodStart,periodEnd,rows,closedAt:100100,loanSettlementBatchId:batch.id,paymentRefs:batch.paymentRefs};
        const closure=buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
        batch.closureId=closure.id;
        applyPayrollLoanSettlementBatch([employee],batch,{now:100100});
        return {employee,c,batch,amount};
    });
}
function summary(raw, batchId) {
    const employee=unpackEmployeeFingerprints(raw);
    const batch=listPayrollLoanSettlementBatches([employee],{batchId})[0];
    return {balance:getAccountSummary(employee).balance, voided:batch?.voided,
        activeConverted:employee.loans.flatMap(l => l.payments || []).filter(p => p.origin==='conversion'&&!p.voided)
            .reduce((total,p)=>total+p.amount,0)};
}
suite('Conflicto financiero con dos clientes SDK y transacciones reales', () => {
    let a,b,serial=0;
    const ref=(d,id)=>sdk.doc(d.firestore,'users',UID,'employees',id);
    async function device(name) {
        const app=apps.initializeApp({projectId:PROJECT,apiKey:'demo-payroll-key'},name);
        const firestore=sdk.getFirestore(app);
        sdk.connectFirestoreEmulator(firestore,'127.0.0.1',Number(HOST.split(':')[1]),{mockUserToken:{sub:UID,user_id:UID}});
        let shim,repo;
        jest.isolateModules(()=>{
            shim=require('../../modules/data/firebase.js');
            repo=require('../../modules/services/EmployeeRepository.js').EmployeeRepository;
        });
        shim.__useDevice({firestore,uid:UID});
        return {app,firestore,repo,shim};
    }
    beforeAll(async()=>{
        const res=await fetch('http://'+HOST+'/emulator/v1/projects/'+PROJECT+':securityRules',{
            method:'PUT',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:fs.readFileSync(path.resolve(__dirname,'../../../firestore.rules'),'utf8')}]}})
        });
        if(!res.ok) throw Error(await res.text());
        a=await device('payroll-device-A'); b=await device('payroll-device-B');
        await sdk.setDoc(sdk.doc(a.firestore,'users',UID,'projectsV1',WORK),{id:WORK,status:'active'});
    });
    afterAll(async()=>{
        for(const d of [a,b].filter(Boolean)) {
            await sdk.terminate(d.firestore);
            await apps.deleteApp(d.app);
        }
    });
    const cases=[];
    for(const operation of ['undo','restore']) for(const first of ['conversion','cancel']) for(const route of ['saveOne','saveLoanLedger']) {
        cases.push([operation,first,route]);
    }
    test.each(cases)('%s, primero %s, segundo %s: rechaza sin sobrescribir la nube',async(operation,first,route)=>{
        const {employee,c,batch,amount}=make('employee-'+(++serial));
        if(operation==='restore') at(200000,()=>undoConsolidation(employee,c.id,{at:200000}));
        const conversion=clone(employee), cancellation=clone(employee);
        at(250000,()=>operation==='restore' ? restoreConsolidation(conversion,c.id,{at:250000})
            : undoConsolidation(conversion,c.id,{at:250000}));
        at(300000,()=>undoPayrollLoanSettlementBatch([cancellation],batch.id,{now:300000}));
        const one=clone(first==='conversion'?conversion:cancellation);
        const two=clone(first==='conversion'?cancellation:conversion);
        expect(summary(one,batch.id).balance).toBe(first==='conversion'?0:amount);
        expect(summary(two,batch.id).balance).toBe(first==='conversion'?amount:0);
        await sdk.setDoc(ref(a,employee.id),clone(employee));
        // The first causal write is permitted through the actual repository.
        await a.repo.saveOne(one,{mergeRemote:true});
        const before=(await sdk.getDocFromServer(ref(b,employee.id))).data();
        expect(summary(before,batch.id)).toMatchObject({balance:first==='conversion'?0:amount,voided:first==='cancel'});
        const frozen=clone(two);
        const operationPromise=route==='saveOne' ? b.repo.saveOne(two,{mergeRemote:true}) : b.repo.saveLoanLedger(two,UID);
        await expect(operationPromise).rejects.toMatchObject({code:'failed-precondition',reason:'payroll-consolidation-conflict'});
        const after=(await sdk.getDocFromServer(ref(a,employee.id))).data();
        expect(after).toEqual(before);
        expect(two).toEqual(frozen);
        expect(summary(after,batch.id)).toMatchObject({balance:first==='conversion'?0:amount,voided:first==='cancel'});
    });
    test('control: deshacer la misma consolidación desde dos dispositivos es idempotente',async()=>{
        const {employee,c,batch,amount}=make('employee-'+(++serial));
        const left=clone(employee),right=clone(employee);
        at(200000,()=>undoConsolidation(left,c.id,{at:200000}));
        at(300000,()=>undoConsolidation(right,c.id,{at:300000}));
        await sdk.setDoc(ref(a,employee.id),clone(employee));
        await a.repo.saveOne(left,{mergeRemote:true});
        await b.repo.saveLoanLedger(right,UID);
        const saved=(await sdk.getDocFromServer(ref(a,employee.id))).data();
        expect(summary(saved,batch.id)).toEqual({balance:0,voided:false,activeConverted:amount});
    });
});
